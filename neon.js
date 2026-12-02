import { neon } from '@neondatabase/serverless';

let database;

export function getDatabase() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    const error = new Error('DATABASE_URL must be configured with a Neon connection string.');
    error.status = 503;
    throw error;
  }
  if (!database) database = neon(connectionString);
  return database;
}

export function queryDatabase(query, parameters = []) {
  return getDatabase().query(query, parameters);
}
