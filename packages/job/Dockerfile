# syntax=docker/dockerfile:1

# ============================================================
# Stage 1: Build
# ============================================================
FROM node:22-slim AS builder

WORKDIR /app

# Copy root workspace manifests and lock file first for layer caching
COPY package.json package-lock.json tsconfig.base.json ./

# Copy every package manifest so npm can resolve workspace topology
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/job/package.json    ./packages/job/package.json

# Install all deps (devDependencies are required for tsc)
RUN npm ci --workspace=packages/shared --workspace=packages/job

# Copy TypeScript source
COPY packages/shared ./packages/shared
COPY packages/job    ./packages/job

# Build shared first (job depends on @haraka/shared)
RUN npm -w packages/shared run build
RUN npm -w packages/job    run build

# ============================================================
# Stage 2: Production
# ============================================================
FROM node:22-slim AS production

ENV NODE_ENV=production
WORKDIR /app

# Tokyo pickup MP4s use Noto CJK, Pillow/NumPy and FFmpeg (H.264/AAC).
RUN apt-get update && apt-get install -y --no-install-recommends \
    fontconfig fonts-noto-cjk ffmpeg python3-pil python3-numpy \
  && fc-cache -fv \
  && rm -rf /var/lib/apt/lists/*

# Copy root workspace manifests
COPY package.json package-lock.json tsconfig.base.json ./

# Copy every package manifest (npm needs these to wire up workspaces)
COPY packages/shared/package.json ./packages/shared/package.json
COPY packages/job/package.json    ./packages/job/package.json

# Install production deps only.
# npm will create the workspace symlink node_modules/@haraka/shared ->
# packages/shared automatically because it is listed in workspaces[].
RUN npm ci --omit=dev --workspace=packages/shared --workspace=packages/job

# Copy compiled output from builder.
# The symlink at node_modules/@haraka/shared points into packages/shared,
# so copying the dist directory here is all that is needed.
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/job/dist    ./packages/job/dist
COPY --from=builder /app/packages/job/assets  ./packages/job/assets

# Use a non-root user for security
RUN groupadd --system --gid 1001 nodejs && \
    useradd  --system --uid 1001 --gid nodejs appuser && \
    chown -R appuser:nodejs /app

USER appuser

# Cloud Run Jobs: JOB_NAME env var selects which job logic to execute.
# No port is exposed because jobs are not HTTP services.
CMD ["node", "packages/job/dist/index.js"]
