FROM serversideup/php@sha256:32cd3e7b02a2f9014d7f272f8299eea7dca8eba1e44bbb3971bac28693df2cb8
USER root
# Locked upstream Pest browser plugin requires sockets even for CLI discovery.
RUN sed -i 's|http://nginx.org/|https://nginx.org/|' /etc/apk/repositories \
  && apk update \
  && apk add --virtual .mpf-sockets-build linux-headers \
  && docker-php-ext-install sockets \
  && apk del .mpf-sockets-build \
  && php -r 'exit(extension_loaded("sockets") ? 0 : 1);' \
  && rm -rf /var/cache/apk/*
ENTRYPOINT ["sh"]
