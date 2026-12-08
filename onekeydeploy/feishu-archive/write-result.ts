import { readFileSync } from 'node:fs';
import type pg from 'pg';
import { saveArchiveWorkerResult } from '../../api/src/modules/content-library/sources/archive/workerResult';
import { withLocalAuthor } from './local-author';

const input = JSON.parse(readFileSync(0, 'utf8'));
withLocalAuthor(false, (db) => saveArchiveWorkerResult(db as unknown as pg.PoolClient, input))
  .then((result) => console.log(JSON.stringify(result)))
  .catch((error) => {
    console.error('Archive commit failed', error.code || error.name);
    process.exitCode = 1;
  });
