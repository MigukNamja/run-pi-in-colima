export const PINNED_HAPROXY_CONFIG = `global
  log stdout format raw local0
  maxconn 256
  expose-experimental-directives

defaults
  log global
  mode http
  option httplog
  option dontlognull
  timeout http-request 10s
  timeout connect 10s
  timeout client 10m
  timeout server 10m

listen p_greenpt
  bind *:8081
  http-request normalize-uri fragment-strip
  http-request normalize-uri percent-decode-unreserved strict
  http-request normalize-uri path-merge-slashes
  http-request normalize-uri path-strip-dot
  http-request normalize-uri path-strip-dotdot full
  http-request deny deny_status 403 if { path_reg -i (%2f|%5c) }
  http-request deny deny_status 403 if !METH_POST !METH_GET
  http-request deny deny_status 403 if METH_POST !{ path_reg ^/v1/chat/completions$ } !{ path_reg ^/v1/completions$ } !{ path_reg ^/v1/messages$ }
  http-request deny deny_status 403 if METH_GET !{ path_reg ^/v1/models$ }
  http-request del-header X-Forwarded- -m beg
  http-request del-header Forwarded
  http-request set-header Host api.eu.greenpt.ai
  http-request set-header Authorization "Bearer \${GREENPT_API_KEY}"
  http-request del-header x-api-key
  server upstream api.eu.greenpt.ai:443 ssl verify required ca-file /etc/ssl/certs/ca-certificates.crt sni str(api.eu.greenpt.ai)

listen p_kapitsa
  bind *:8082
  http-request normalize-uri fragment-strip
  http-request normalize-uri percent-decode-unreserved strict
  http-request normalize-uri path-merge-slashes
  http-request normalize-uri path-strip-dot
  http-request normalize-uri path-strip-dotdot full
  http-request deny deny_status 403 if { path_reg -i (%2f|%5c) }
  http-request deny deny_status 403 if !METH_POST !METH_GET
  http-request deny deny_status 403 if METH_POST !{ path_reg ^/v1/chat/completions$ } !{ path_reg ^/v1/completions$ } !{ path_reg ^/v1/messages$ } !{ path_reg ^/v1/embeddings$ } !{ path_reg ^/v1/systemone$ }
  http-request deny deny_status 403 if METH_GET !{ path_reg ^/v1/models$ } !{ path_reg ^/health$ } !{ path_reg ^/props$ }
  http-request del-header X-Forwarded- -m beg
  http-request del-header Forwarded
  http-request set-header Host host.docker.internal:8001
  http-request set-header Authorization "Bearer \${KAPITSA_API_KEY}"
  http-request del-header x-api-key
  server upstream host.docker.internal:8001

listen p_splash
  bind *:8083
  http-request normalize-uri fragment-strip
  http-request normalize-uri percent-decode-unreserved strict
  http-request normalize-uri path-merge-slashes
  http-request normalize-uri path-strip-dot
  http-request normalize-uri path-strip-dotdot full
  http-request deny deny_status 403 if { path_reg -i (%2f|%5c) }
  http-request deny deny_status 403 if !METH_POST !METH_GET
  http-request deny deny_status 403 if METH_POST !{ path_reg ^/v1/chat/completions$ } !{ path_reg ^/v1/completions$ } !{ path_reg ^/v1/messages$ } !{ path_reg ^/v1/embeddings$ } !{ path_reg ^/v1/systemone$ }
  http-request deny deny_status 403 if METH_GET !{ path_reg ^/v1/models$ } !{ path_reg ^/health$ } !{ path_reg ^/props$ }
  http-request del-header X-Forwarded- -m beg
  http-request del-header Forwarded
  http-request set-header Host host.docker.internal:8001
  http-request del-header Authorization
  http-request del-header x-api-key
  server upstream host.docker.internal:8001

listen p_tensorx
  bind *:8084
  http-request normalize-uri fragment-strip
  http-request normalize-uri percent-decode-unreserved strict
  http-request normalize-uri path-merge-slashes
  http-request normalize-uri path-strip-dot
  http-request normalize-uri path-strip-dotdot full
  http-request deny deny_status 403 if { path_reg -i (%2f|%5c) }
  http-request deny deny_status 403 if !METH_POST !METH_GET
  http-request deny deny_status 403 if METH_POST !{ path_reg ^/v1/chat/completions$ } !{ path_reg ^/v1/completions$ } !{ path_reg ^/v1/messages$ }
  http-request deny deny_status 403 if METH_GET !{ path_reg ^/v1/models$ }
  http-request del-header X-Forwarded- -m beg
  http-request del-header Forwarded
  http-request set-header Host api.tensorx.example
  http-request set-header Authorization "Bearer \${TENSORX_API_KEY}"
  http-request del-header x-api-key
  server upstream api.tensorx.example:443 ssl verify required ca-file /etc/ssl/certs/ca-certificates.crt sni str(api.tensorx.example)
`;
