
if shopt -u patsub_replacement 2>/dev/null; then :; fi

seam_workspace()             { printf '%s\n' "/home/agent/workspace"; }
seam_sandbox_home()          { printf '%s\n' "/home/agent"; }
seam_config_stage()          { printf '%s\n' "$(seam_sandbox_home)/.sandcastle-config"; }
seam_pi_config_tail()        { printf '%s\n' ".pi/agent"; }
seam_models_host_rel()       { printf '%s\n' ".sandcastle/models.json"; }
seam_advisor_host_rel()      { printf '%s\n' ".sandcastle/advisor.json"; }
seam_advisor_pick_rel()      { printf '%s\n' ".sandcastle/advisor.pick.json"; }
seam_skills_host_tail()      { printf '%s\n' ".agents/skills"; }
seam_agents_host_tail()      { printf '%s\n' ".pi/agent/agents"; }
seam_sessions_rel()          { printf '%s\n' ".sandcastle/pi-sessions"; }
seam_outbox_host_rel()       { printf '%s\n' ".sandcastle/outbox"; }
seam_outbox_target()         { printf '%s\n' "$(seam_sandbox_home)/outbox"; }
seam_afk_excluded_forwards() { printf '%s\n' "TAILSCALE_AUTHKEY OBSIDIAN_API_KEY"; }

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
  printf 'SEAM_ADVISOR_PICK_REL=%s\n' "$(seam_advisor_pick_rel)"
}

seam_afk_wiring_values() {
  printf 'AFK_OUTBOX_REL=%s\n' "$(seam_outbox_host_rel)"
  printf 'AFK_OUTBOX_TARGET=%s\n' "$(seam_outbox_target)"
  printf 'AFK_EXCL_FORWARDS=%s\n' "$(seam_afk_excluded_forwards)"
}
