with_case() {
  case "$1" in
    a|b)
      echo ab
      ;;
    (c)
      echo c
      ;;
    *)
      echo other
      ;;
  esac
}
