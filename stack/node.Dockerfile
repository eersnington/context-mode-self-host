FROM node:22-bookworm-slim

ARG OPEN_ORANGE_VERSION
ARG RIVETKIT_VERSION

# Pinned pnpm, with the install scripts open-orange needs allowed. The build fails if
# open-orange does not resolve the expected RivetKit.
WORKDIR /opt/orange
RUN corepack enable pnpm \
	&& corepack prepare pnpm@10.34.9 --activate \
	&& echo '{"private":true,"packageManager":"pnpm@10.34.9","pnpm":{"onlyBuiltDependencies":["cbor-extract","esbuild","workerd"]}}' > package.json \
	&& pnpm add "open-orange@${OPEN_ORANGE_VERSION}" \
	&& found=$(node -p "require('$(readlink -f node_modules/open-orange)/../rivetkit/package.json').version") \
	&& [ "$found" = "${RIVETKIT_VERSION}" ]

ENV PATH=/opt/orange/node_modules/.bin:$PATH NODE_ENV=production
WORKDIR /app
