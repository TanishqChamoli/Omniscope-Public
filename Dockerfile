# Stage 1: Build the frontend
FROM node:22-alpine AS builder

WORKDIR /app

# Install dependencies first (cached on lockfile only — env-var changes below
# must NOT bust this heavy layer)
COPY package.json package-lock.json ./
RUN npm ci

# Accept build-time Vite env vars (placed AFTER npm ci so rotating a key doesn't
# force a full dependency reinstall on rebuild)
ARG VITE_CESIUM_ION_TOKEN
ARG VITE_FIRMS_API_KEY
ARG VITE_FLIGHTS_API_BASE=/api/flights
ARG VITE_CABLES_BASE_URL=/api/cables
ARG VITE_EONET_BASE_URL=https://eonet.gsfc.nasa.gov/api/v3
ARG VITE_USGS_VOLCANO_BASE_URL=https://volcanoes.usgs.gov
ARG VITE_DEFAULT_IMAGERY_ASSET_ID=3

# Make them available during build (Vite reads process.env.VITE_* at build time)
ENV VITE_CESIUM_ION_TOKEN=${VITE_CESIUM_ION_TOKEN}
ENV VITE_FIRMS_API_KEY=${VITE_FIRMS_API_KEY}
ENV VITE_FLIGHTS_API_BASE=${VITE_FLIGHTS_API_BASE}
ENV VITE_CABLES_BASE_URL=${VITE_CABLES_BASE_URL}
ENV VITE_EONET_BASE_URL=${VITE_EONET_BASE_URL}
ENV VITE_USGS_VOLCANO_BASE_URL=${VITE_USGS_VOLCANO_BASE_URL}
ENV VITE_DEFAULT_IMAGERY_ASSET_ID=${VITE_DEFAULT_IMAGERY_ASSET_ID}

# Copy source and build
COPY index.html vite.config.ts tsconfig.json vite-env.d.ts components.json ./
COPY src/ ./src/
COPY public/ ./public/

RUN npm run build

# Stage 2: Serve with nginx
FROM nginx:alpine

# Remove default nginx config
RUN rm /etc/nginx/conf.d/default.conf

# Copy custom nginx config
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf

# Copy built assets from builder stage
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
