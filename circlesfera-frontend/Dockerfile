# check=skip=SecretsUsedInArgOrEnv
# Build Stage
# Base images come from the public mirror of Docker's official images, at
# the same pinned digest: Docker Hub limits anonymous downloads per address,
# and the build runners share theirs. The deploys build from the
# repository's own copy of these same digests instead
# (scripts/use-own-base-images.sh): the public mirror also stops serving once
# its allowance is used up.
FROM public.ecr.aws/docker/library/node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build

WORKDIR /app

# Copy shared package
COPY circlesfera-shared ./circlesfera-shared
WORKDIR /app/circlesfera-shared
RUN npm ci && npm run build

# Copy frontend package files
WORKDIR /app
COPY circlesfera-frontend/package*.json ./circlesfera-frontend/
COPY biome.json ./biome.json

WORKDIR /app/circlesfera-frontend

# Install dependencies
RUN npm ci

# Copy frontend source code
COPY circlesfera-frontend .

# Declare build arguments for Vite (baked into the SPA at build time)
ARG VITE_API_URL
ARG VITE_LIVEKIT_URL
ARG VITE_SENTRY_DSN
ARG VITE_TURNSTILE_SITE_KEY
ARG VITE_MAPBOX_ACCESS_TOKEN
# "true" shows recorded broadcasts; anything else hides them.
ARG VITE_LIVE_RECORDING_ENABLED=false
ARG VITE_SENTRY_RELEASE
ENV VITE_API_URL=$VITE_API_URL
ENV VITE_LIVEKIT_URL=$VITE_LIVEKIT_URL
ENV VITE_SENTRY_DSN=$VITE_SENTRY_DSN
ENV VITE_TURNSTILE_SITE_KEY=$VITE_TURNSTILE_SITE_KEY
ENV VITE_MAPBOX_ACCESS_TOKEN=$VITE_MAPBOX_ACCESS_TOKEN
ENV VITE_LIVE_RECORDING_ENABLED=$VITE_LIVE_RECORDING_ENABLED
ENV VITE_SENTRY_RELEASE=$VITE_SENTRY_RELEASE

# Build the application. Who provides the service comes as secrets, which the
# image and the record of the build do not keep; without the three, the site
# has no legal notice.
RUN --mount=type=secret,id=seller_name \
    --mount=type=secret,id=seller_tax_id \
    --mount=type=secret,id=seller_address \
    VITE_SELLER_NAME="$(cat /run/secrets/seller_name 2>/dev/null || true)" \
    VITE_SELLER_TAX_ID="$(cat /run/secrets/seller_tax_id 2>/dev/null || true)" \
    VITE_SELLER_ADDRESS="$(cat /run/secrets/seller_address 2>/dev/null || true)" \
    npm run build

# Production Stage
FROM public.ecr.aws/docker/library/nginx:alpine@sha256:25a0ee122bb000ec1286aa01f6dd34c8e01fb1a2c730e723398c513093cdc2c8 AS production

# Copy the built application from the build stage to Nginx html directory
COPY --from=build /app/circlesfera-frontend/dist /usr/share/nginx/html

# Copy custom nginx config
COPY circlesfera-frontend/nginx.conf /etc/nginx/conf.d/default.conf

# Expose port 80
EXPOSE 80

# Start Nginx
CMD ["nginx", "-g", "daemon off;"]
