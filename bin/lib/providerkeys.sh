PROVIDERKEYS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$PROVIDERKEYS_DIR/envcheck.sh"

PK_KEYLESS_SENTINEL="$ENV_KEYLESS_SENTINEL"
PK_BLESSED_LITERAL="ollama"

PK_KEY_DEST="$(env_proxy_store_dir)/provider-keys.env (bin/bootstrap-store.sh writes it; bin/migrate-proxy-stage1.sh migrates an old .sandcastle/.env)"

PK_REF_CHARSET='^[A-Za-z0-9._:@/-]+$'
PK_PROVIDER_NAME_CHARSET='^[A-Za-z0-9._:@-]+$'
PK_LEVEL_TAIL_RE='^(.*):(off|minimal|low|medium|high|xhigh|max)$'

source "$PROVIDERKEYS_DIR/providerkeyslib/refuse.sh"
source "$PROVIDERKEYS_DIR/providerkeyslib/parsewire.sh"
source "$PROVIDERKEYS_DIR/providerkeyslib/pkparse.sh"
source "$PROVIDERKEYS_DIR/providerkeyslib/translate.sh"
source "$PROVIDERKEYS_DIR/providerkeyslib/modelindex.sh"
source "$PROVIDERKEYS_DIR/providerkeyslib/modelref.sh"
source "$PROVIDERKEYS_DIR/providerkeyslib/stale.sh"
source "$PROVIDERKEYS_DIR/providerkeyslib/reportstate.sh"
