with_heredoc() {
  cat <<'BODY'
}
if (x) { && ||
BODY
  if true; then
    echo ok
  fi
}
