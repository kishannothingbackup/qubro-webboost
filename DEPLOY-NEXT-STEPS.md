# Deploy notes

Live: https://qubro-webboost.vercel.app (Vercel project `qubro-webboost`,
team backup20). Repo: kishannothingbackup/qubro-webboost.

Sessions persist in the private Vercel Blob store
`qubro-webboost-sessions`, connected to the project; the
`BLOB_READ_WRITE_TOKEN` env var is provisioned by Vercel. No manual
database step and nothing paid.

Redeploy: deploy the source directory to the existing Vercel project
(production), then verify `/api/health` reports `"store":"vercel-blob"`,
create a session, and poll it repeatedly to confirm persistence.

Extension: load `extension/` unpacked; pair it with the session ID and
host token shown in the dashboard's pairing card.
