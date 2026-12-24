// How many transactions the write-ahead log of an open database holds: the last frame of each one carries the size of the database
// (https://www.sqlite.org/fileformat2.html#the_write_ahead_log). The log starts empty for the first connection to a file.
import { existsSync, readFileSync } from 'node:fs';

export function walCommits(path) {
  const log = existsSync(`${path}-wal`) ? readFileSync(`${path}-wal`) : Buffer.alloc(0);
  let count = 0;
  if (log.length) for (let at = 32, frame = 24 + log.readUInt32BE(8); at + frame <= log.length; at += frame) if (log.readUInt32BE(at + 4) > 0) count++;
  return count;
}
