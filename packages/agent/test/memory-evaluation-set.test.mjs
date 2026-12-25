// Runs the draft labelled memory evaluation set (fixtures/memory-evaluation-set.json) through every retrieval mode
// on PostgreSQL with pgvector, among 900 synthetic distractor memories, and compares the approximate (HNSW) index
// with exact search. The first test embeds with a deterministic local reference (hashed words and character trigrams),
// so its numbers are a regression baseline for the harness. The second embeds with a real model, behind any API that is
// compatible with OpenAI's: a local server such as Ollama, or a provider. The third keeps the owner's review sheet in step.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PostgresAgentMemory, AgentSemanticMemory, evaluateAgentMemoryRetrieval } from '../dist/index.js';

const url = process.env.APP_MIXER_TEST_POSTGRES_URL,
  api = process.env.APP_MIXER_TEST_EMBEDDINGS_URL,
  model = process.env.APP_MIXER_TEST_EMBEDDINGS_MODEL,
  key = process.env.APP_MIXER_TEST_EMBEDDINGS_KEY,
  set = JSON.parse(readFileSync(new URL('./fixtures/memory-evaluation-set.json', import.meta.url), 'utf8'));
const DIMENSIONS = 256,
  STOP = new Set(
    'a an and are as at be by do does for from has have how i in is it its of on or our should the their them then to us was we what when which who why will with would after all can get must per some that this there these those up use'.split(
      ' '
    )
  );
const hash = text => {
  let h = 2166136261;
  for (const c of text) {
    h ^= c.codePointAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
};
const stem = word => word.replace(/(ings?|ed|es|s)$/, '') || word;
/** Reference embedder: L2-normalised counts of hashed words and character trigrams. Deterministic and local. */
function embed(text) {
  const vector = new Array(DIMENSIONS).fill(0),
    words =
      text
        .toLowerCase()
        .match(/[a-z0-9]+/g)
        ?.filter(word => !STOP.has(word))
        .map(stem) ?? [];
  for (const word of words) {
    vector[hash('w:' + word) % DIMENSIONS] += 2;
    const padded = `#${word}#`;
    for (let i = 0; i + 3 <= padded.length; i++) vector[hash('t:' + padded.slice(i, i + 3)) % DIMENSIONS] += 1;
  }
  const norm = Math.hypot(...vector) || 1;
  return vector.map(value => value / norm);
}
// Distractors reuse the corpus vocabulary so they compete for the same features.
const vocabulary = [
  ...new Set(
    Object.values(set.entries)
      .join(' ')
      .toLowerCase()
      .match(/[a-z]+/g)
  )
];
const distractor = n => {
  let seed = (n * 2654435761) >>> 0;
  const pick = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return vocabulary[seed % vocabulary.length];
  };
  return `Ticket ${n}: ${Array.from({ length: 9 }, pick).join(' ')}.`;
};

// Proposed floors for this reference embedder (a regression gate). Production thresholds must be set by the owner
// for the chosen embedding model, from the report this test prints.
// Lexical search requires every query token, so it is scored on the keyword cases' exact-term queries; the natural
// questions are also reported for lexical search, without a floor, to show that limitation.
const floors = {
  semantic: { meanRecall: 0.75, meanReciprocalRank: 0.7 },
  hybrid: { meanRecall: 0.7, meanReciprocalRank: 0.7 },
  indexed: { meanRecall: 0.75, meanReciprocalRank: 0.7, meanExactRecall: 0.95 },
  'lexical keywords': { meanRecall: 0.8, meanReciprocalRank: 0.7 },
  'lexical questions': {}
};

/** Store the set among the distractors, run every mode, print a report and fail below a floor. */
async function evaluate(t, embedder, floors) {
  const schema = 'memory_eval_' + randomUUID().replaceAll('-', ''),
    admin = new pg.Pool({ connectionString: url }),
    pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema},public`, max: 4 });
  const transaction = async operation => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await operation((sql, args) => client.query(sql, args));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  };
  try {
    await admin.query('CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public');
    await admin.query(`CREATE SCHEMA "${schema}"`);
    const scope = { tenantId: 'tenant', agentId: 'support', owner: { kind: 'organization', id: 'org' }, kind: 'semantic' },
      actor = { tenantId: 'tenant', principalId: 'agent' };
    const store = new PostgresAgentMemory({
      enabled: true,
      textIndex: true,
      vectorIndex: { modelId: embedder.modelId, dimensions: embedder.dimensions },
      maxEntries: 1000,
      maxTtlMs: 10 ** 9,
      clock: () => 100,
      authorize: () => true,
      query: (sql, args) => pool.query(sql, args),
      transaction
    });
    await store.initialize();
    const memory = new AgentSemanticMemory(store, embedder),
      options = { expectedRevision: null, expiresAt: 10 ** 8, provenance: { kind: 'run', id: 'evaluation' } };
    const texts = { ...set.entries };
    for (let n = 1; n <= 900; n++) texts['distractor-' + n] = distractor(n);
    await embedder.prepare?.(
      Object.values(texts),
      set.cases.map(item => item.query)
    );
    for (const [id, text] of Object.entries(texts)) await memory.put(actor, scope, id, text, options);
    const cases = set.cases.map(({ id, query, relevantIds }) => ({ id, query, relevantIds })),
      keywords = set.cases.filter(item => item.lexicalQuery).map(({ id, lexicalQuery, relevantIds }) => ({ id, query: lexicalQuery, relevantIds }));
    const reports = {},
      runs = [
        ['semantic', 'semantic', cases, {}],
        ['hybrid', 'hybrid', cases, {}],
        ['indexed', 'indexed', cases, { compareExact: true }],
        ['lexical keywords', 'lexical', keywords, {}],
        ['lexical questions', 'lexical', cases, {}]
      ];
    for (const [name, mode, selected, extra] of runs) {
      reports[name] = await evaluateAgentMemoryRetrieval({ memory, actor, scope, mode, limit: 5, cases: selected, ...extra });
      const r = reports[name],
        byCategory = {};
      for (const result of r.cases) {
        const category = set.cases.find(item => item.id === result.id).category;
        (byCategory[category] ??= []).push(result.recall);
      }
      t.diagnostic(
        `${name}: recall ${r.meanRecall.toFixed(3)}, precision@5 ${r.meanPrecision.toFixed(3)}, MRR ${r.meanReciprocalRank.toFixed(3)}, nDCG ${r.meanNdcg.toFixed(3)}${r.meanExactRecall === undefined ? '' : `, recall against exact search ${r.meanExactRecall.toFixed(3)}`}; recall by category ${Object.entries(
          byCategory
        )
          .map(([k, v]) => `${k} ${(v.reduce((a, b) => a + b, 0) / v.length).toFixed(2)}`)
          .join(', ')}`
      );
      const missed = r.cases.filter(result => result.recall < 1).map(result => result.id);
      if (missed.length) t.diagnostic(`${name} incomplete: ${missed.join(', ')}`);
      for (const [metric, floor] of Object.entries(floors[name])) assert.ok(r[metric] >= floor, `${name} ${metric} ${r[metric]} is below the proposed floor ${floor}`);
    }
    assert.equal(reports.indexed.cases.length, set.cases.length);
    assert.equal(reports['lexical keywords'].cases.length, 8);
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {});
    await admin.end();
  }
}

test('the draft memory evaluation set runs in every mode and the HNSW index matches exact search', { skip: !url && 'set APP_MIXER_TEST_POSTGRES_URL to run against PostgreSQL', timeout: 600000 }, t =>
  evaluate(t, { modelId: 'reference-v1', dimensions: DIMENSIONS, embed: async text => embed(text) }, floors)
);

// Proposed for whichever embedding model production will use (docs/plans/memory-evaluation-review.md).
const proposed = {
  semantic: { meanRecall: 0.95, meanReciprocalRank: 0.95 },
  hybrid: {},
  indexed: { meanRecall: 0.95, meanReciprocalRank: 0.95, meanExactRecall: 0.97 },
  'lexical keywords': floors['lexical keywords'],
  'lexical questions': {}
};
// What a model was trained to see in front of a stored text and in front of a question, for every version of it. Other models get the bare text.
const prefixes = {
  embeddinggemma: { document: 'title: none | text: ', query: 'task: search result | query: ' },
  'mxbai-embed-large': { document: '', query: 'Represent this sentence for searching relevant passages: ' },
  'nomic-embed-text': { document: 'search_document: ', query: 'search_query: ' },
  'qwen3-embedding': { document: '', query: 'Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery:' }
};
test(
  'the draft memory evaluation set reaches the proposed scores with a real embedding model',
  { skip: !(url && api && model) && 'set APP_MIXER_TEST_POSTGRES_URL, APP_MIXER_TEST_EMBEDDINGS_URL and APP_MIXER_TEST_EMBEDDINGS_MODEL', timeout: 600000 },
  async t => {
    const vectors = { document: new Map(), query: new Map() },
      family = Object.keys(prefixes).find(name => model.toLowerCase().includes(name)),
      request = async (texts, use) => {
        const prefix = prefixes[family]?.[use] ?? '',
          response = await fetch(api + '/embeddings', {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...(key && { authorization: 'Bearer ' + key }) },
            body: JSON.stringify({ model, input: texts.map(text => prefix + text) })
          });
        if (!response.ok) throw Error(`The embeddings API answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
        for (const { index, embedding } of (await response.json()).data) vectors[use].set(texts[index], embedding);
      },
      // Batches take half the time of single requests.
      prepare = async (documents, queries) => {
        for (let i = 0; i < documents.length; i += 100) await request(documents.slice(i, i + 100), 'document');
        await request(queries, 'query');
      };
    await request(['a text'], 'document');
    await evaluate(t, { modelId: model, dimensions: vectors.document.get('a text').length, embed: async (text, use) => vectors[use].get(text), prepare }, proposed);
  }
);

test('the review sheet shows every question with its labelled memories, and the closest other one', () => {
  const lines = readFileSync(new URL('../../../docs/plans/memory-evaluation-review.md', import.meta.url), 'utf8').split(/\r?\n/),
    start = lines.findIndex(line => line.startsWith('| Question | Expected')) + 2,
    rows = lines.slice(start, lines.indexOf('', start)).map(line => line.slice(2, -2).split(' | ')),
    labelled = set.cases.map(({ query, relevantIds }) => [query, relevantIds.map(id => set.entries[id]).join('<br>')]);
  assert.deepEqual(
    rows.map(([query, expected]) => [query, expected]),
    labelled
  );
  const texts = Object.values(set.entries);
  for (const [query, expected, other] of rows) assert.ok(texts.includes(other) && !expected.split('<br>').includes(other), query);
});
