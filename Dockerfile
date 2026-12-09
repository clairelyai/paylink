# PayLink — stablecoin payment links on Aevum testnet.
# One image serves the app + agent API on :3000.
# No secrets are baked in: the operator key is passed at runtime
# (-e OPERATOR_PRIVATE_KEY), and the contract address comes from
# deployments/aevum.json (public on-chain data, included in the image).
FROM node:20-slim

WORKDIR /app

# Production dependencies first (better layer caching).
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

# The app. .dockerignore keeps secrets and local state out.
COPY . ./

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

CMD ["node", "server/src/index.js"]
