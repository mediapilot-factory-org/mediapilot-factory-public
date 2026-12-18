FROM alpine:3.22.2@sha256:85f2b723e106c34644cd5851d7e81ee87da98ac54672b29947c052a45d31dc2f AS fetch

ARG AGE_VERSION=1.3.2
ARG AGE_ARCHIVE_SHA256=cbe24006683f8eb669266162894b9a522a1af52f2665fbc63a4bb032ed26ac10

WORKDIR /work
RUN wget -q "https://github.com/FiloSottile/age/releases/download/v${AGE_VERSION}/age-v${AGE_VERSION}-linux-amd64.tar.gz" \
    && echo "${AGE_ARCHIVE_SHA256}  age-v${AGE_VERSION}-linux-amd64.tar.gz" | sha256sum -c - \
    && tar -xzf "age-v${AGE_VERSION}-linux-amd64.tar.gz" \
    && test "$(./age/age --version)" = "v${AGE_VERSION}"

FROM scratch
COPY --from=fetch /work/age/age /usr/local/bin/age
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/age"]
