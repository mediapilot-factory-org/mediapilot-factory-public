FROM node:24.18.0-alpine

WORKDIR /app
COPY proxy.mjs /app/proxy.mjs

ENV LISTEN_HOST=0.0.0.0 \
    LISTEN_PORT=8787 \
    MAX_BODY_BYTES=1048576

USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "proxy.mjs"]
