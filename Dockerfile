FROM node:22-alpine
LABEL org.opencontainers.image.source="https://github.com/s41uc0/nye-invite-src" \
      org.opencontainers.image.description="NYE invite and sign-up page (Home Assistant app)"
WORKDIR /opt/nye
COPY package.json server.js admin.html ./
COPY public ./public
COPY home-assistant/run.js ./run.js
CMD ["node", "/opt/nye/run.js"]
