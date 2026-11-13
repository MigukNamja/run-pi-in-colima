with_hash() {
  echo "#" # if (x) { } &&
  echo foo#bar
  if true; then
    echo ok
  fi
}
