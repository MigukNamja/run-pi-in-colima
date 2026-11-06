
if shopt -u patsub_replacement 2>/dev/null; then :; fi

seam_workspace()             { printf '%s\n' "/home/agent/workspace"; }
seam_sandbox_home()          { printf '%s\n' "/home/agent"; }
seam_config_stage()          { printf '%s\n' "$(seam_sandbox_home)/.sandcastle-config"; }
seam_pi_config_tail()        { printf '%s\n' ".pi/agent"; }
seam_models_host_rel()       { printf '%s\n' ".sandcastle/models.json"; }
seam_advisor_host_rel()      { printf '%s\n' ".sandcastle/advisor.json"; }
seam_skills_host_tail()      { printf '%s\n' ".agents/skills"; }
seam_agents_host_tail()      { printf '%s\n' ".pi/agent/agents"; }
seam_sessions_rel()          { printf '%s\n' ".sandcastle/pi-sessions"; }
seam_outbox_host_rel()       { printf '%s\n' ".sandcastle/outbox"; }
seam_outbox_target()         { printf '%s\n' "$(seam_sandbox_home)/outbox"; }
seam_chief_home()            { printf '%s\n' "/home/chief"; }
seam_chief_sessions_target() { printf '%s\n' "/sandcastle/pi-sessions"; }
seam_afk_excluded_forwards() { printf '%s\n' "TAILSCALE_AUTHKEY"; }
seam_chief_required_forwards() { printf '%s\n' "TAILSCALE_AUTHKEY"; }
seam_chief_static_env_names() { printf '%s\n' "FM_BACKEND FM_HOME PI_CODING_AGENT_SESSION_DIR HERDR_ENV HERDR_BROKER_ADDR HERDR_BROKER_TOKEN CHIEF_PROXY_HOST CHIEF_PROXY_PORT CHIEF_DRIVER_TOKEN TAILSCALE_AUTHKEY CHIEF_FORCE_RESEED"; }

seam_tui_render_values() {
  printf 'SEAM_SANDBOX_HOME=%s\n' "$(seam_sandbox_home)"
  printf 'SEAM_WORKSPACE=%s\n' "$(seam_workspace)"
  printf 'SEAM_CONFIG_STAGE=%s\n' "$(seam_config_stage)"
  printf 'SEAM_MODELS_HOST_REL=%s\n' "$(seam_models_host_rel)"
  printf 'SEAM_ADVISOR_HOST_REL=%s\n' "$(seam_advisor_host_rel)"
  printf 'SEAM_SKILLS_HOST_TAIL=%s\n' "$(seam_skills_host_tail)"
  printf 'SEAM_AGENTS_HOST_TAIL=%s\n' "$(seam_agents_host_tail)"
  printf 'SEAM_SESSIONS_REL=%s\n' "$(seam_sessions_rel)"
}

seam_dockerfile_render_values() {
  printf 'SEAM_WORKSPACE=%s\n' "$(seam_workspace)"
  printf 'SEAM_CONFIG_STAGE=%s\n' "$(seam_config_stage)"
  printf 'SEAM_MODELS_HOST_REL=%s\n' "$(seam_models_host_rel)"
  printf 'SEAM_SESSIONS_REL=%s\n' "$(seam_sessions_rel)"
}

seam_entrypoint_render_values() {
  printf 'SEAM_SANDBOX_HOME=%s\n' "$(seam_sandbox_home)"
  printf 'SEAM_WORKSPACE=%s\n' "$(seam_workspace)"
  printf 'SEAM_CONFIG_STAGE=%s\n' "$(seam_config_stage)"
  printf 'SEAM_PI_CONFIG_TAIL=%s\n' "$(seam_pi_config_tail)"
}

seam_afk_wiring_values() {
  printf 'AFK_OUTBOX_REL=%s\n' "$(seam_outbox_host_rel)"
  printf 'AFK_OUTBOX_TARGET=%s\n' "$(seam_outbox_target)"
  printf 'AFK_EXCL_FORWARDS=%s\n' "$(seam_afk_excluded_forwards)"
}

seam_chief_run_args() {
  local root="$1" container="$2" image="$3" volume="$4" dial_host="$5" port="$6" \
    proxy_token="$7" driver_token="$8" force_reseed="$9" tailscale_value="${10}"
  local home sessions_target sessions_rel sessions_src models_src
  home="$(seam_chief_home)"
  sessions_target="$(seam_chief_sessions_target)"
  sessions_rel="$(seam_sessions_rel)"
  sessions_src="$root/$sessions_rel"
  models_src="$root/$(seam_models_host_rel)"
  local args=()
  args=(
    -d --name "$container"
    --restart no
    --log-driver json-file
    --log-opt max-size=10m
    --log-opt max-file=3
    -v "$volume:$home"
    -v "$sessions_src:$sessions_target:ro"
    -e "FM_BACKEND=herdr"
    -e "FM_HOME=$home"
    -e "PI_CODING_AGENT_SESSION_DIR=$home/${sessions_rel##*/}"
    -e "HERDR_ENV=1"
    -e "HERDR_BROKER_ADDR=$dial_host:$port"
    -e "HERDR_BROKER_TOKEN=$proxy_token"
    -e "CHIEF_PROXY_HOST=$dial_host"
    -e "CHIEF_PROXY_PORT=$port"
    -e "CHIEF_DRIVER_TOKEN=$driver_token"
    -e "TAILSCALE_AUTHKEY=$tailscale_value"
    -e "CHIEF_FORCE_RESEED=$force_reseed"
    -v "$models_src:$home/$(seam_pi_config_tail)/models.json:ro"
  )
  args+=("$image")
  printf '%s\n' "${args[@]}"
}
