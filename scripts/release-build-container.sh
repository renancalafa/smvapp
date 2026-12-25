#!/usr/bin/env bash

release_build_image='docker.io/library/node@sha256:6d0f2491e51b4048eed896495be5b492622e469ccfd8f232ca01304ad639c40c'

run_release_build_container() (
  set -euo pipefail
  local output="$1" archive="$2" cli="$3" probe="$4" entry="$5" public_key="$6"
  local bridge="smv$(openssl rand -hex 5)"
  local input_blocked=false forward_blocked=false chain_created=false network_created=false
  local container_started=false remaining docker_config resolver
  local -a dns_flags=()

  docker_config="$(mktemp -d)"
  # Ignore Docker contexts, registry credentials and proxy injection from the runner's profile.
  docker() {
    env -i PATH=/usr/bin:/bin HOME="$docker_config" /usr/bin/docker \
      --config "$docker_config" --host unix:///var/run/docker.sock "$@"
  }

  cleanup() {
    if $container_started; then
      docker rm -f "$bridge" >/dev/null 2>&1 || true
      if ! remaining="$(docker ps -aq --filter "name=^/$bridge$")" || [[ -n "$remaining" ]]; then
        echo "Unable to confirm container removal. Leaving isolation rules in place for runner teardown." >&2
        return 1
      fi
    fi
    if $input_blocked; then sudo -n iptables -w -D INPUT -i "$bridge" -j DROP; fi
    if $forward_blocked; then sudo -n iptables -w -D DOCKER-USER -i "$bridge" -j "$bridge"; fi
    if $chain_created; then
      sudo -n iptables -w -F "$bridge"
      sudo -n iptables -w -X "$bridge"
    fi
    if $network_created; then docker network rm "$bridge" >/dev/null; fi
    if [[ -f "$docker_config/build.log" ]]; then rm -- "$docker_config/build.log"; fi
    rmdir "$docker_config"
  }
  trap cleanup EXIT
  test "$(uname -sm)" = 'Linux x86_64'
  test "$(id -u)" -ne 0
  docker network create --driver bridge --ipv6=false \
    --opt "com.docker.network.bridge.name=$bridge" \
    --opt com.docker.network.bridge.enable_icc=false "$bridge" >/dev/null
  network_created=true
  sudo -n iptables -w -C FORWARD -j DOCKER-USER
  sudo -n iptables -w -N "$bridge"
  chain_created=true
  # Block host listeners and non-public targets, including cloud metadata.
  sudo -n iptables -w -I INPUT 1 -i "$bridge" -j DROP
  input_blocked=true
  # Docker forwards DNS from the container namespace. Permit only the
  # runner's upstream IPv4 resolvers, on the DNS port.
  for resolver_file in /run/systemd/resolve/resolv.conf /etc/resolv.conf; do
    [[ -r "$resolver_file" ]] || continue
    while read -r resolver; do
      [[ "$resolver" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ && "$resolver" != 127.* ]] || continue
      dns_flags+=(--dns "$resolver")
      sudo -n iptables -w -A "$bridge" -d "$resolver" -p udp --dport 53 -j RETURN
      sudo -n iptables -w -A "$bridge" -d "$resolver" -p tcp --dport 53 -j RETURN
    done < <(awk '$1 == "nameserver" { print $2 }' "$resolver_file")
    if (( ${#dns_flags[@]} )); then break; fi
  done
  if (( ${#dns_flags[@]} == 0 )); then
    echo "No upstream IPv4 DNS resolver is available to the container." >&2
    exit 1
  fi
  for range in 0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 \
    172.16.0.0/12 192.168.0.0/16 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4; do
    sudo -n iptables -w -A "$bridge" -d "$range" -j DROP
  done
  sudo -n iptables -w -A "$bridge" -p tcp --dport 443 -j RETURN
  sudo -n iptables -w -A "$bridge" -j DROP
  sudo -n iptables -w -I DOCKER-USER 1 -i "$bridge" -j "$bridge"
  forward_blocked=true

  # Redirect untrusted output off the Actions command channel.
  container_started=true
  if ! docker run --rm --name "$bridge" --pull always --platform linux/amd64 \
    --network "$bridge" "${dns_flags[@]}" --sysctl net.ipv6.conf.all.disable_ipv6=1 \
    --user "$(id -u):$(id -g)" --read-only --cap-drop ALL --security-opt no-new-privileges \
    --pids-limit 512 --init --tmpfs /tmp:rw,nosuid,nodev,mode=1777 \
    --mount "type=bind,src=$archive,dst=/inputs/source.tar,readonly" \
    --mount "type=bind,src=$cli,dst=/inputs/vercel,readonly" \
    --mount "type=bind,src=$probe,dst=/inputs/inspect.mjs,readonly" \
    --mount "type=bind,src=$entry,dst=/inputs/entry.sh,readonly" \
    --mount "type=bind,src=$output,dst=/build" \
    --entrypoint /bin/bash "$release_build_image" /inputs/entry.sh "$public_key" > "$docker_config/build.log" 2>&1; then
    # Strip control characters and Actions command delimiters from untrusted diagnostics.
    tail -c 12000 "$docker_config/build.log" | LC_ALL=C tr -cd '\11\12\40-\176' | sed 's/::/: :/g; s/^/[container] /'
    echo "Isolated release build or dependency probe failed." >&2
    exit 1
  fi
  # Docker run is synchronous and --rm removes the container on exit.
  remaining="$(docker ps -aq --filter "name=^/$bridge$")"
  test -z "$remaining"
  container_started=false
)
