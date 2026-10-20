source "$SCRIPT_DIR/lib/b.sh"
source bin/lib/b.sh \
  || true
a_thing() { echo a; }
a_thing
