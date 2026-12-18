// Vercel serverless entry: same Express app, in-memory store on the warm
// instance. No database and no manual DATABASE_URL step.
import app from '../backend/src/app.js';
export default app;
