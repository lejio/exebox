# Exebox docs

Fumadocs (Next.js + MDX) for **execute sandbox**.

## Local

```bash
cd docs
npm ci
npm run dev
```

Open http://localhost:3000 — docs live under `/docs`.

## Deploy to a sandbox

Requires `exebox init` (inventory + Incus client cert + Pangolin secrets).

```bash
# from repo root, after cargo install --path cli
exebox deploy --dir docs --public
# or: cd docs && exebox deploy
```

`exebox.toml` sets `name = "docs"`, `memory = 4`, `public = true` so the URL is `https://docs.<base-domain>`.

Next.js uses `output: "standalone"` so the guest can run `node server.js` on port 80.
