// Vercel serverless entry: same Express app. Sessions persist in a private
// Vercel Blob store (BLOB_READ_WRITE_TOKEN, connected to the project), so
// they survive cold starts. No manual database step.
import app from '../backend/src/app.js';
export default app;
