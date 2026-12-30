# Telnexa auto-deploy (GitHub → Lightsail)

Push to `main` → GitHub Actions builds the backend image, pushes it to
GHCR, then (once the secrets below exist) creates a new Lightsail
deployment for `setupbox-server` (eu-west-2) reusing the current
deployment's environment variables and public endpoint — only the image
changes — and waits until `/api/health` reports the new version.

**Until you add the secrets, the deploy job skips green** with a clear
log message and you deploy manually in Lightsail as before. Nothing
breaks.

## One-time setup (about 10 minutes)

1. AWS Console → IAM → Users → Create user `telnexa-deploy`
   (no console access needed; programmatic only).
2. Attach an inline policy with ONLY Lightsail deployment rights:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": [
      "lightsail:GetContainerServices",
      "lightsail:CreateContainerServiceDeployment"
    ],
    "Resource": "*"
  }]
}
```

3. Create an access key for that user (Application running outside AWS).
4. GitHub repo `pateldhruvin23/setupbox` → Settings → Secrets and
   variables → Actions → New repository secret, add three:
   - `AWS_ACCESS_KEY_ID`
   - `AWS_SECRET_ACCESS_KEY`
   - `AWS_REGION` = `eu-west-2`
5. Push any commit (or re-run the workflow). Watch Actions →
   "Build backend Docker image" → `deploy-lightsail` job. It should end
   with `Auto-deploy live: v<version>`.

Never paste the AWS secret key in chat, code, or screenshots. If it ever
leaks: IAM → user → deactivate the key, make a new one, update GitHub.

Note: the frontend still deploys itself on Vercel on push. Only the
backend needed this. First deployment of a brand-new Lightsail service
must still be done manually in the console (env vars live there).
