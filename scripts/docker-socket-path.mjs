import { isAbsolute } from "node:path";

const defaultDockerSocketPath = "/var/run/docker.sock";

export function resolveDockerSocketPath(dockerHost) {
  if (dockerHost === undefined || dockerHost === "") {
    return defaultDockerSocketPath;
  }

  const unixPrefix = "unix://";
  const socketPath = dockerHost.startsWith(unixPrefix)
    ? dockerHost.slice(unixPrefix.length)
    : "";
  if (!isAbsolute(socketPath)) {
    throw new Error("DOCKER_HOST must use an absolute Unix socket path");
  }

  return socketPath;
}
