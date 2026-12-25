# Review of the memory evaluation set

On 2026-12-25 the product owner agreed to all four proposals below. The scores under 4 are now required of the embedding model that production uses.

An agent searches its memories before it answers. This set measures whether it finds the right ones: 40 memories of an invented support team, 24 questions, and for each question the memories that a search has to find. How it is measured is described in [Evaluation set](../agent-memory.md#evaluation-set).

## 1. Are the labels right?

**Agreed: yes, all 24.** In [the table](#questions-and-labels), is everything under "Expected" an answer to the question, and is the memory in the last column not one?

Only one row is open to argument: "Tell me about the Acme Corp account and contract" is so broad that a memory about contracts in general might count too. Four of the six models tried below rank an expected memory first for all 24 questions, which supports the labels but cannot replace your judgement.

## 2. Is the mix right?

**Agreed: yes, to start with. Add real questions once the agent is in use.** Eight questions share words with their memory, eight say the same in other words, four have two answers, and for four there is a similar memory that is wrong.

Not covered are languages other than English, questions that no memory answers, and real data.

## 3. Which embedding model will production use?

**Agreed: EmbeddingGemma 2.** It found every expected memory, always ranked one first, and lost nothing with the index. Its licence is Apache 2.0, it handles more than 100 languages and texts longer than any memory ([Google's model card](https://ai.google.dev/gemma/docs/embeddinggemma/model_card_2)), and it is small enough to run on a processor beside the agent, so no memory leaves your systems.

| Model | Licence | File | Texts per second | Recall | MRR | Recall with the index |
| --- | --- | --- | --- | --- | --- | --- |
| **EmbeddingGemma 2** (text part, 271M) | Apache 2.0 | 310 MB | 50 | 1.000 | 1.000 | 1.000 |
| EmbeddingGemma 1 (300M) | Gemma terms | 328 MB | 77 | 1.000 | 1.000 | 1.000 |
| Granite Embedding (278M, multilingual) | Apache 2.0 | 562 MB | 40 | 0.979 | 1.000 | 0.979 |
| Nomic Embed Text 1.5 | Apache 2.0 | 274 MB | 26 | 0.979 | 1.000 | 0.979 |
| mxbai-embed-large 1 | Apache 2.0 | 670 MB | 13 | 0.979 | 0.958 | 0.979 |
| Qwen3 Embedding (0.6B) | Apache 2.0 | 639 MB | 30 | 0.979 | 0.979 | 0.938 |

Recall is the share of the expected memories that are among the first five results. MRR is 1 if an expected memory always comes first, and 0.5 if it always comes second. The speed is that of short texts on four processors without a graphics card.

All six find almost everything, so on this set quality alone does not decide. A model behind a paid interface can be measured the same way, but then every memory and every question is sent to its provider.

## 4. Which scores must a deployment reach?

**Agreed: recall and MRR of at least 0.95, with and without the index, and with the index at least 0.97 of what an exact search finds.** At most one question may then miss its memory. The test already checks this for whichever model it is given. Five of the six pass; Qwen3 Embedding passes when the index looks at 200 candidates instead of 100.

There is no proposal for hybrid search. It was worse than semantic search with every model (recall 0.81), because words that a question shares with the wrong memory count as much as the meaning. For questions in whole sentences, use `semantic` or `indexed`.

## What follows

The set's status is approved, and `.github/workflows/local-models.yml` fails if EmbeddingGemma 2 misses one of the scores: every week, on `main`, and on pull requests that touch the memory code. Another model must reach them before it replaces this one. For TASK-033 only production is left: the per-tenant indexes there, measured at their real size.

## Questions and labels

The last column is the closest memory that is not expected, as EmbeddingGemma 2 ranks them.

| Question | Expected | Closest other memory |
| --- | --- | --- |
| How many days do customers have to request a refund? | Refunds are allowed within 30 days of purchase with a receipt. | Digital downloads cannot be refunded once the license key has been revealed. |
| What is the API rate limit per access token? | The public API allows 600 requests per minute per access token. | API tokens can be rotated from the developer settings page without downtime. |
| Who is the main contact at Acme Corp? | The main contact at Acme Corp is Lena Fischer, head of procurement. | Acme Corp renews its contract every January and negotiates volume discounts. |
| When are invoices for annual contracts payable? | Invoices are payable within 45 days for annual contracts. | Acme Corp renews its contract every January and negotiates volume discounts. |
| When is the guest wifi password changed? | The office guest wifi password is changed on the first Monday of each month. | API tokens can be rotated from the developer settings page without downtime. |
| Does single sign-on support Okta? | Single sign-on supports Okta and Azure AD through SAML. | The Pro plan includes 10 seats, priority support and single sign-on. |
| When are support transcripts deleted? | Customer support transcripts are deleted after 18 months. | The startup credits from the cloud provider expire in November. |
| Is economy class required for short flights? | Economy class is required for flights shorter than six hours. | The Pro plan includes 10 seats, priority support and single sign-on. |
| How often should Dana hear from us? | Dana prefers a weekly email digest instead of daily notifications. | Dana works from Lisbon and schedules meetings in the Western European time zone. |
| Which language should Kenji's write-ups use? | Kenji asked for all summaries to be written in Japanese. | API tokens can be rotated from the developer settings page without downtime. |
| Why were some customers billed twice? | Duplicate card charges happened when the payment provider timed out and the client retried. | Prices for European customers are billed in euros. |
| Pictures would not load for users in Europe; what happened? | A CDN outage on April 12 caused image loading failures in Europe for forty minutes. | Prices for European customers are billed in euros. |
| Reports arrive late after the clocks change | Scheduled reports are sent an hour late after daylight saving time changes. | Several customers asked for Slack notifications when a report finishes. |
| The export control is hard to see with the dark theme | In dark mode the export button is nearly invisible on the reports page. | To export data as CSV, open the report, choose Export, then select comma separated values. |
| What computer setup does a new employee get? | New hires receive a laptop on their first day and must enrol it in device management. | All employees must use multi-factor authentication with a hardware key. |
| How quickly must urgent enterprise requests be answered? | Enterprise customers receive a four hour response time for urgent tickets. | Severity one incidents must page the on-call engineer and the incident commander immediately. |
| What do we know about the March database failover? | On March 3 the primary database failed over to the replica after disk exhaustion.<br>The postmortem for the March database failover recommended disk usage alerts at 80 percent. | The startup credits from the cloud provider expire in November. |
| Globex mobile app sync problems | Globex considered cancelling after repeated sync failures in the mobile app.<br>The mobile sync bug affecting Globex was fixed in version 4.2. | On March 3 the primary database failed over to the replica after disk exhaustion. |
| What are the rules for refunds? | Refunds are allowed within 30 days of purchase with a receipt.<br>Digital downloads cannot be refunded once the license key has been revealed. | The Free plan is limited to one project and community support. |
| Tell me about the Acme Corp account and contract | Acme Corp renews its contract every January and negotiates volume discounts.<br>The main contact at Acme Corp is Lena Fischer, head of procurement. | Invoices are payable within 45 days for annual contracts. |
| How many seats does the Pro plan include? | The Pro plan includes 10 seats, priority support and single sign-on. | The Free plan is limited to one project and community support. |
| How do I rotate an API token? | API tokens can be rotated from the developer settings page without downtime. | The public API allows 600 requests per minute per access token. |
| Which time zone does Dana schedule meetings in? | Dana works from Lisbon and schedules meetings in the Western European time zone. | Dana prefers a weekly email digest instead of daily notifications. |
| Who must be paged for a severity one incident? | Severity one incidents must page the on-call engineer and the incident commander immediately. | New hires receive a laptop on their first day and must enrol it in device management. |
