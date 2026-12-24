// Limits how long one test file may run. run-tests.mjs and coverage.mjs import this, which refuses a bad limit before anything starts, and preload it
// into the process of each test file. A test that times out can leave a server or a child process open, which keeps its file running for ever; the run
// then waits until CI cancels the whole job, and nothing in the log says which file it was. Past the limit this names the file and what it left open,
// and ends it, so the run goes on and reports that file as failed. Node's own --test-timeout does this on Node 22 only: from Node 24 on it limits each
// test, not the file.
import { relative } from 'node:path';

const configured = process.env.APP_MIXER_TEST_FILE_LIMIT_SECONDS ?? '900';
if (!/^[1-9]\d{0,4}$/.test(configured)) {
  console.error('APP_MIXER_TEST_FILE_LIMIT_SECONDS must be a whole number of seconds from 1 to 99999');
  process.exit(1);
}
// Node sets NODE_TEST_CONTEXT for the processes of the test files only. The timer does not keep a finished file running.
if (process.env.NODE_TEST_CONTEXT)
  setTimeout(
    () => {
      const open = [...new Set(process.getActiveResourcesInfo())].join(', ');
      console.error(`${relative(process.cwd(), process.argv[1])} was still running after ${configured} seconds and was stopped. Still open: ${open}`);
      process.exit(1);
    },
    Number(configured) * 1000
  ).unref();
