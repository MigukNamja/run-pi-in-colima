ENV_DIR="${BASH_SOURCE[0]%/*}"
[[ "$ENV_DIR" == "${BASH_SOURCE[0]}" ]] && ENV_DIR=.
ENV_DIR="$(cd "$ENV_DIR" && pwd)"

ENV_KEYLESS_SENTINEL="no key required"

ENV_FORWARD_VOCAB="" ENV_FORWARD_MJS="" ENV_FORWARD_LINES="" ENV_FORWARD_BAD=0 ENV_PROXY_LINES="" ENV_PROXY_BAD=0

source "$ENV_DIR/envchecklib/die.sh"
source "$ENV_DIR/envchecklib/providerdoc.sh"
source "$ENV_DIR/envchecklib/value.sh"
source "$ENV_DIR/envchecklib/store.sh"
source "$ENV_DIR/envchecklib/forward.sh"
source "$ENV_DIR/envchecklib/proxygate.sh"
source "$ENV_DIR/envchecklib/agreement.sh"
