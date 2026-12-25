import pg from 'pg';
import { createReconcileHandler } from '../reconcile.mjs';

export const POST = createReconcileHandler({
  createClient: (config) => new pg.Client(config),
});

// Explicit no-op method response for health/unauthorized browser requests.
export const GET = POST;
