# Build from the repository root, like the other images:
#   docker build -f web/Dockerfile -t web .
FROM node:25-alpine AS build
# Same layout as the repository, so the app finds ../model/destinations.json.
WORKDIR /app/web

# Dependencies first, so code changes do not reinstall them.
COPY web/package.json web/package-lock.json ./
RUN npm ci

COPY web/index.html web/tsconfig.json web/vite.config.ts ./
COPY model/destinations.json ../model/destinations.json
COPY web/src ./src
RUN npm run build

# Runs as a non-root user and listens on 8080.
FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/web/dist /usr/share/nginx/html
EXPOSE 8080
