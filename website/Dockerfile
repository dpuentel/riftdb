FROM node:26-alpine AS builder
WORKDIR /repo

ENV ASTRO_TELEMETRY_DISABLED=1
RUN npm install -g pnpm@12.23.0

COPY package.json ./package.json
COPY docs ./docs
COPY website ./website

WORKDIR /repo/website
RUN pnpm install --frozen-lockfile
RUN pnpm build

FROM nginx:stable-alpine
COPY website/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /repo/website/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
