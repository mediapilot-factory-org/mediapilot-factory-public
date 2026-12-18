# syntax=docker/dockerfile:1.20.0@sha256:26147acbda4f14c5add9946e2fd2ed543fc402884fd75146bd342a7f6271dc1d
FROM node:24.18.0-slim AS build

WORKDIR /app

RUN corepack enable \
  && corepack prepare pnpm@11.13.0 --activate

COPY --parents \
  package.json \
  pnpm-lock.yaml \
  pnpm-workspace.yaml \
  apps/scheduler/package.json \
  apps/golden-evaluator/package.json \
  packages \
  ./

RUN pnpm install --frozen-lockfile --filter @mediapilot/scheduler...

COPY --parents \
  apps/scheduler \
  apps/golden-evaluator \
  ./

RUN pnpm --filter @mediapilot/scheduler... build


FROM node:24.18.0-slim AS runtime-base

WORKDIR /app
ENV NODE_ENV=production
ENV MEDIAPILOT_REMOTION_CHROMIUM_PATH=/usr/bin/chromium

COPY --parents \
  package.json \
  pnpm-lock.yaml \
  pnpm-workspace.yaml \
  apps/scheduler/package.json \
  apps/golden-evaluator/package.json \
  packages \
  ./

RUN corepack enable \
  && corepack prepare pnpm@11.13.0 --activate \
  && pnpm install --prod --frozen-lockfile --filter @mediapilot/scheduler... \
  && mkdir -p /app/apps/scheduler/node_modules/@mediapilot \
  && ln -s /app/packages/domain /app/apps/scheduler/node_modules/@mediapilot/domain

COPY --parents --from=build \
  /app/./apps/scheduler/dist \
  /app/./apps/golden-evaluator/dist \
  /app/./apps/golden-evaluator/data \
  /app/./packages/domain/dist \
  /app/./packages/application/dist \
  /app/./packages/contracts/dist \
  /app/./packages/db/dist \
  /app/./packages/audio-ffmpeg/dist \
  /app/./packages/llm-openai/dist \
  /app/./packages/object-storage-s3/dist \
  /app/./packages/video-ffmpeg/dist \
  /app/./packages/voice-google/dist \
  ./

RUN cd /app/apps/scheduler \
  && node --input-type=module -e "import('@mediapilot/domain')"

# Keep bulky media packages out of the preceding workspace layers.
# The slim base lacks a system CA bundle. Bootstrap CI apt from Node's bundled roots.
ARG MEDIAPILOT_CI_HTTPS_APT=0
RUN set -eu; \
  set -- docker.io ffmpeg chromium fonts-dejavu-core; \
  if [ "$MEDIAPILOT_CI_HTTPS_APT" = "1" ]; then \
    node -e 'process.stdout.write(require("node:tls").rootCertificates.join("\n") + "\n")' > /tmp/mediapilot-ci-apt-ca.pem; \
    printf 'Acquire::https::CaInfo "/tmp/mediapilot-ci-apt-ca.pem";\n' > /etc/apt/apt.conf.d/99mediapilot-ci-ca; \
    sed -i 's|^URIs: http://deb\.debian\.org/|URIs: https://deb.debian.org/|' /etc/apt/sources.list.d/debian.sources; \
    set -- ca-certificates "$@"; \
  fi; \
  apt-get update; \
  apt-get install --no-install-recommends -y "$@"; \
  if [ "$MEDIAPILOT_CI_HTTPS_APT" = "1" ]; then \
    test -s /etc/ssl/certs/ca-certificates.crt; \
    rm /etc/apt/apt.conf.d/99mediapilot-ci-ca /tmp/mediapilot-ci-apt-ca.pem; \
  fi; \
  rm -rf /var/lib/apt/lists/*

WORKDIR /app/apps/scheduler
EXPOSE 3001

CMD ["node", "dist/server.js"]


# Build explicitly with --target piper-internal for private internal qualification.
FROM runtime-base AS piper-internal

LABEL org.mediapilot.piper.use="internal-qualification-only"

COPY apps/scheduler/runtime/piper-internal.requirements.txt /tmp/piper-internal.requirements.txt
RUN test "$(dpkg --print-architecture)" = amd64 \
  && apt-get update \
  && apt-get install --no-install-recommends -y ca-certificates python3-venv \
  && rm -rf /var/lib/apt/lists/* \
  && python3 -m venv /opt/mediapilot/piper/venv \
  && /opt/mediapilot/piper/venv/bin/python -m pip --isolated install \
     --no-cache-dir --disable-pip-version-check --index-url https://pypi.org/simple \
     --require-hashes --only-binary=:all: -r /tmp/piper-internal.requirements.txt \
  && /opt/mediapilot/piper/venv/bin/python -m pip check \
  && rm /tmp/piper-internal.requirements.txt

ADD --checksum=sha256:b1d946fd68d0347155fa59bce0a018924abbef3c1561181db45ca463d83963ef https://huggingface.co/rhasspy/piper-voices/resolve/670c4b326e8dfbdbbe6c14a9c5f56d4bb93dcd05/fr/fr_FR/siwis/medium/fr_FR-siwis-medium.onnx /opt/mediapilot/piper/model/fr_FR-siwis-medium.onnx
ADD --checksum=sha256:3b3efdbcdcae930c40d8255527170ec5c87bf05e510b67f53d75fd028df40f43 https://huggingface.co/rhasspy/piper-voices/resolve/670c4b326e8dfbdbbe6c14a9c5f56d4bb93dcd05/fr/fr_FR/siwis/medium/fr_FR-siwis-medium.onnx.json /opt/mediapilot/piper/model/fr_FR-siwis-medium.onnx.json
ADD --checksum=sha256:f75d76ec577b5e7a49a7462883d31ef65383022387818a9a0b75bdaf90b9010c https://huggingface.co/rhasspy/piper-voices/resolve/670c4b326e8dfbdbbe6c14a9c5f56d4bb93dcd05/fr/fr_FR/siwis/medium/MODEL_CARD /opt/mediapilot/piper/model/siwis-MODEL_CARD.txt
RUN chmod 0555 /opt/mediapilot/piper/model && chmod 0444 /opt/mediapilot/piper/model/*

COPY apps/scheduler/runtime/piper-siwis.py apps/scheduler/runtime/verify-piper-image.mjs ./runtime/
ENV MEDIAPILOT_PIPER_MODEL_DIRECTORY=/opt/mediapilot/piper/model
USER node
RUN --network=none node runtime/verify-piper-image.mjs


FROM runtime-base AS supertonic-runtime

COPY apps/scheduler/runtime/supertonic-f1.requirements.txt /tmp/supertonic-f1.requirements.txt
RUN test "$(dpkg --print-architecture)" = amd64 \
  && apt-get update \
  && apt-get install --no-install-recommends -y bzip2 ca-certificates python3-venv \
  && rm -rf /var/lib/apt/lists/* \
  && python3 -m venv /opt/mediapilot/supertonic/venv \
  && /opt/mediapilot/supertonic/venv/bin/python -m pip --isolated install \
     --no-cache-dir --disable-pip-version-check --index-url https://pypi.org/simple \
     --require-hashes --only-binary=:all: -r /tmp/supertonic-f1.requirements.txt \
  && /opt/mediapilot/supertonic/venv/bin/python -m pip check \
  && rm /tmp/supertonic-f1.requirements.txt

COPY apps/scheduler/runtime/supertonic-f1.py apps/scheduler/runtime/supertonic-f1-model.json ./runtime/


FROM supertonic-runtime AS supertonic-model

ADD --checksum=sha256:82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427 https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2 /tmp/supertonic-model.tar.bz2
ADD --checksum=sha256:0d944a9110fed9a9602d60e0423a272903e7bd21ab060490774efc77c2275e9f https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/LICENSE /opt/mediapilot/supertonic/model/LICENSE.upstream
RUN tar -xjf /tmp/supertonic-model.tar.bz2 --strip-components=1 --no-same-owner --no-same-permissions -C /opt/mediapilot/supertonic/model \
  && /opt/mediapilot/supertonic/venv/bin/python -I -B runtime/supertonic-f1.py /opt/mediapilot/supertonic/model --verify-model \
  && chmod 0555 /opt/mediapilot/supertonic/model \
  && chmod 0444 /opt/mediapilot/supertonic/model/*


# Build explicitly with --target supertonic for CPU narration.
FROM supertonic-runtime AS supertonic

COPY --from=supertonic-model /opt/mediapilot/supertonic/model /opt/mediapilot/supertonic/model
ENV MEDIAPILOT_SUPERTONIC_MODEL_DIRECTORY=/opt/mediapilot/supertonic/model
USER node


# Private Scheduler image for deployments also retaining licensed internal Piper qualification.
FROM piper-internal AS supertonic-piper-internal

COPY --from=supertonic /opt/mediapilot/supertonic /opt/mediapilot/supertonic
COPY --from=supertonic /app/apps/scheduler/runtime/supertonic-f1.py /app/apps/scheduler/runtime/supertonic-f1-model.json ./runtime/
ENV MEDIAPILOT_SUPERTONIC_MODEL_DIRECTORY=/opt/mediapilot/supertonic/model
USER node


FROM supertonic-piper-internal AS supertonic-image-proof
COPY apps/scheduler/runtime/verify-supertonic-f1-image.mjs ./runtime/
RUN --network=none node runtime/verify-supertonic-f1-image.mjs


FROM scratch AS supertonic-smoke
COPY --from=supertonic-image-proof /tmp/supertonic-f1-evidence/ /


FROM runtime-base AS runtime
USER node
