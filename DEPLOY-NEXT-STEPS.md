# Ship steps (need Kishan's approval cards)

Built and verified locally 18 Dec 2026. GitHub repo creation approval timed
out while Kishan was unavailable, so nothing was created/pushed/deployed yet.

1. Create repo: `/opt/hatch/bin/github call-tool --name create_repository --arguments-json '{"name":"qubro-webboost","description":"Qubro WebBoost — QR-paired helper devices optimize heavy website graphics for mobile phones","private":false,"autoInit":false}'`
2. Push snapshot (empty repo, branch main):
   `/opt/hatch/bin/github push-files --owner kishannothingbackup --repo qubro-webboost --branch main --message "Qubro WebBoost: QR-paired helper devices optimize heavy website graphics" --source-dir /home/hatch/workspace/qubro-webboost --paths-file /home/hatch/workspace/qubro-webboost-paths.txt`
   Then record sync entry per snapshot-push.md adjacent record.
3. Vercel: create project `qubro-webboost` in team backup20
   (team_dgYDa5RRmNWSy8nyOScBTlTI), deploy source files with
   create_deployment (files inline/uploaded), target production, SSO off.
   vercel.json builds frontend and serves api/index.js serverless.
4. Verify: GET https://qubro-webboost.vercel.app/ , /api/health,
   create session, join as helper, run demo image task, check download.
5. Kishan: load extension/ unpacked in chrome://extensions, test QR with
   a real phone.
