// Create the Cloudflare Pages project for the PayLink demo (once only).
// Writes /tmp/cf-create-paylink.json with {code} for:
//   /opt/hatch/bin/cloudflare execute --arguments-json /tmp/cf-create-paylink.json
// Safe to re-run: if the project already exists the API returns an error
// and the deploy step can proceed anyway.
import { writeFileSync } from "node:fs";
const code = `async () => {
  return cloudflare.request({ method: "POST", path: \`/accounts/\${accountId}/pages/projects\`, body: { name: "paylink", production_branch: "main" } });
}`;
writeFileSync("/tmp/cf-create-paylink.json", JSON.stringify({ code }));
console.log("ok");
