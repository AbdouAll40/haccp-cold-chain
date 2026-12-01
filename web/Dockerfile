# Stage 1: install the front-end libraries from npm (versions pinned in package-lock.json)
FROM node:20-alpine AS deps
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY lib.js ./
COPY tests ./tests
# The helper tests run during the build: a broken lib.js never becomes an image
RUN npm test

# Stage 2: static files served by nginx, nothing loaded from a CDN at runtime
FROM nginx:1.31-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html app.js lib.js style.css favicon.svg /usr/share/nginx/html/
COPY --from=deps /build/node_modules/chart.js/dist/chart.umd.js /usr/share/nginx/html/vendor/chart.umd.js
COPY --from=deps /build/node_modules/leaflet/dist/ /usr/share/nginx/html/vendor/leaflet/
COPY --from=deps /build/node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2 \
                 /build/node_modules/@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2 \
                 /usr/share/nginx/html/vendor/fonts/
# 127.0.0.1, not localhost: in Alpine localhost can resolve to ::1 where nginx does not listen
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD wget -q --spider http://127.0.0.1/healthz || exit 1
