#!/bin/sh
# Lets a whole Kubernetes node fail while a scheduled run worker on it holds a run, and verifies that every run still finishes with each
# external effect applied exactly once. Needs a kind cluster with two worker nodes (see .github/workflows/agent-pod-recovery.yml, job
# node-failure); the PostgreSQL and effects pods are kept on the first worker.
#   sh deploy/kubernetes/test-support/agent-recovery/node-failure.sh [namespace] [cluster] [failure]
# The failure is one of
#   kill          the node is killed and the Deployment replaces the lost pod on the other node (the default; the node does not come back)
#   cut-database  packets between the node and PostgreSQL are dropped, but its worker still reaches the external system; later it takes part again
#   cut-node      all packets of the node are dropped, so its worker keeps running, cut off, while the Deployment starts another in its place
set -eu
ns=${1:-agent-node-failure}
cluster=${2:-node-failure}
failure=${3:-kill}
case $failure in kill | cut-database | cut-node) ;; *) echo "unknown failure $failure"; exit 2 ;; esac
survivor=$cluster-worker
victim=$cluster-worker2
dir=deploy/kubernetes/test-support/agent-recovery
script=$dir/run-supervisor.mjs
runs=60
k() { kubectl -n "$ns" "$@"; }
# Run a check every second until it succeeds, for up to the given number of seconds.
until_ok() {
  limit=$1
  shift
  for i in $(seq 1 "$limit"); do
    if "$@"; then return 0; fi
    sleep 1
  done
  echo "gave up after $limit seconds: $*"
  return 1
}
# Dropped, not refused: connections stay open without an answer, as in a real partition. `network -I` cuts, `network -D` heals.
network() {
  if [ "$failure" = cut-database ]; then
    for rule in "FORWARD -d $database" "FORWARD -s $database"; do docker exec "$victim" iptables "$1" $rule -j DROP; done
  else
    for rule in "INPUT -i" "OUTPUT -o" "FORWARD -i" "FORWARD -o"; do docker exec "$victim" iptables "$1" $rule eth0 -j DROP; done
  fi
}
cut=false
kubectl get namespace "$ns" >/dev/null 2>&1 || kubectl create namespace "$ns"
# A pod is refused until its namespace has the default service account, which Kubernetes adds a moment later.
k wait --for=create serviceaccount/default --timeout=60s

# Keep the stateful pods off the node that will fail: with the victim cordoned they can only land on the survivor. The trap uncordons the
# victim and the survivor again if the script stops early (the placement below cordons each in turn), so a failed run does not leave the
# cluster without schedulable workers. It also heals the network.
trap '[ "$cut" = false ] || network -D; kubectl uncordon "$victim" "$survivor" >/dev/null 2>&1 || true' EXIT
kubectl cordon "$victim"
k apply -f "$dir/postgres.yaml" -f "$dir/run-supervisor.yaml"
k wait --for=condition=Ready pod/agent-memory-postgres pod/agent-run-effects --timeout=180s
kubectl uncordon "$victim"
for pod in agent-memory-postgres agent-run-effects; do
  [ "$(k get pod "$pod" -o jsonpath='{.spec.nodeName}')" = "$survivor" ]
done

until_ok 60 k exec agent-run-effects -- node "$script" setup "$runs"

# Evict from an unreachable or not-ready node after 5 seconds instead of the default 300.
k patch deployment/agent-run-workers --type merge -p '{"spec":{"template":{"spec":{
  "tolerations":[
    {"key":"node.kubernetes.io/unreachable","operator":"Exists","effect":"NoExecute","tolerationSeconds":5},
    {"key":"node.kubernetes.io/not-ready","operator":"Exists","effect":"NoExecute","tolerationSeconds":5}]}}}}'
# Place one worker on each node deterministically: cordon the survivor so the first pod lands on the victim, then cordon the victim so the
# second lands on the survivor. Pods that are already running are not moved by a cordon.
kubectl cordon "$survivor"
kubectl uncordon "$victim"
k scale deployment/agent-run-workers --replicas=1
k rollout status deployment/agent-run-workers --timeout=180s
pod=$(k get pods -l app=agent-run-workers -o jsonpath='{.items[0].metadata.name}')
# Keep this worker in the middle of a run until its node fails, however long the steps below take.
until_ok 60 k exec agent-run-effects -- node "$script" holding "$pod"
kubectl uncordon "$survivor"
kubectl cordon "$victim"
k scale deployment/agent-run-workers --replicas=2
k rollout status deployment/agent-run-workers --timeout=180s
kubectl uncordon "$victim"

# One worker must be on each node before the node fails, or the scenario would not test a node with a worker on it.
workers_on() { k get pods -l app=agent-run-workers --field-selector spec.nodeName="$1",status.phase=Running -o jsonpath='{.items[*].metadata.name}'; }
if [ "$(workers_on "$victim")" != "$pod" ] || [ "$(workers_on "$survivor" | wc -w)" -ne 1 ]; then
  echo "expected $pod on $victim and one worker on $survivor"; k get pods -o wide; exit 1
fi

started=$(date +%s)
since() { echo "$(($(date +%s) - started)) seconds"; }
if [ "$failure" = kill ]; then
  docker kill "$victim" >/dev/null
else
  database=$(k get pod agent-memory-postgres -o jsonpath='{.status.podIP}')
  cut=true
  network -I
fi
echo "$failure: node $victim failed while $pod held a run"

if [ "$failure" != cut-database ]; then
  # The control plane marks the node NotReady, evicts the pod, and the Deployment starts a replacement on the survivor.
  replaced() { [ "$(workers_on "$survivor" | wc -w)" -ge 2 ]; }
  until_ok 300 replaced
  echo "two workers were running on $survivor again $(since) after the failure"
fi
until_ok 300 k exec agent-run-effects -- node "$script" done
echo "every run finished $(since) after the failure"

if [ "$failure" != kill ]; then
  # The worker that was cut off is still running. It must have given its runs up before the others took them over. Its node may be unreachable for
  # the API server, so its log is read on the node.
  container=$(docker exec "$victim" crictl ps -q --name worker --label io.kubernetes.pod.name="$pod")
  [ -n "$container" ]
  {
    docker exec "$victim" crictl logs "$container" 2>/dev/null
    for other in $(workers_on "$survivor"); do k logs "$other"; done
  } | k exec -i agent-run-effects -- node "$script" takeover "$pod"
  network -D
  cut=false
  healed=$(date +%s)
fi
if [ "$failure" = cut-database ]; then
  # The node was healthy for the control plane all the time, so its pod was neither replaced nor restarted. It takes part again.
  k exec agent-run-effects -- node "$script" more $((runs + 40))
  until_ok 60 k exec agent-run-effects -- node "$script" resumed "$pod" "$runs"
  echo "$pod worked on new runs $(($(date +%s) - healed)) seconds after the network came back"
  runs=$((runs + 40))
  until_ok 120 k exec agent-run-effects -- node "$script" done
  [ "$(k get pod "$pod" -o jsonpath='{.status.containerStatuses[0].restartCount}')" = 0 ]
elif [ "$failure" = cut-node ]; then
  # The node learns only now that its pod was replaced. The worker drains and stops.
  k wait --for=delete "pod/$pod" --timeout=180s
  echo "$pod was gone $(($(date +%s) - healed)) seconds after the network came back"
  kubectl wait --for=condition=Ready "node/$victim" --timeout=180s
fi
# At least two worker pods did work: the one on the failed node and the one on the survivor, which took over its runs after their leases
# expired. The replacement for the lost pod may or may not have started before the runs finished, so it is not required.
k exec agent-run-effects -- node "$script" verify "$runs" 2
