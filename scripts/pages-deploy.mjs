// Prepare the Cloudflare Pages deployment for the PayLink demo worker.
// Writes /tmp/cf-deploy-paylink.json with {code} for:
//   /opt/hatch/bin/cloudflare execute --arguments-json /tmp/cf-deploy-paylink.json
// The code uploads the worker build (pages-deploy/dist/worker.js) as a new
// production deployment of the `paylink` Pages project. Create the project
// first (see pages-create-project.mjs) if it does not exist yet.
import { readFileSync, writeFileSync } from "node:fs";
const bundle = readFileSync("pages-deploy/dist/worker.js", "utf8");
const code = `async () => {
  const code = ${JSON.stringify(bundle)};
  const form = new FormData();
  form.append("_worker.js", new Blob([code], { type: "application/javascript+module" }), "_worker.js");
  form.append("manifest", JSON.stringify({}));
  form.append("branch", "main");
  return cloudflare.request({ method: "POST", path: \`/accounts/\${accountId}/pages/projects/paylink/deployments\`, body: form });
}`;
writeFileSync("/tmp/cf-deploy-paylink.json", JSON.stringify({ code }));
console.log("ok");
