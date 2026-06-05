FROM node:20-alpine

WORKDIR /app

# Install production dependencies first (layer cached on the lockfile)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Create non-root user
RUN addgroup -S appgroup && adduser -S appuser -G appgroup

# Copy application source
COPY *.mjs ./
COPY db/ ./db/
COPY admin/ ./admin/
# Operator scripts (e.g. the off-hours rollup backfill, run via `docker exec`).
COPY scripts/ ./scripts/

# Drop privileges (own the installed deps + source)
RUN chown -R appuser:appgroup /app
USER appuser

EXPOSE 8787

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD node -e "fetch('http://localhost:8787/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.mjs"]
