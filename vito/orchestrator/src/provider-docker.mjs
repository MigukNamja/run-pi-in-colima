import { execFile } from "node:child_process";

export function dockerExec(args) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile("docker", args, { maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        rejectPromise(new Error(`docker ${args[0]} failed: ${stderr?.toString() || error.message}`));
      } else {
        resolvePromise(stdout.toString());
      }
    });
  });
}

export async function checkImageUid(runDocker, imageName, expectedUid) {
  let stdout;
  try {
    stdout = await runDocker(["image", "inspect", imageName, "--format", "{{.Config.User}}"]);
  } catch {
    throw new Error(`Image '${imageName}' not found locally. Build it first with 'sandcastle docker build-image'.`);
  }
  const imageUser = (stdout ?? "").trim();
  if (!imageUser) return;
  const imageUid = parseInt(imageUser.split(":")[0], 10);
  if (Number.isNaN(imageUid)) return;
  if (imageUid !== expectedUid) {
    throw new Error(
      `UID mismatch: image '${imageName}' was built with UID ${imageUid}, but the expected UID is ${expectedUid}. ` +
        `Rebuild the image with 'sandcastle docker build-image', or pass containerUid: ${imageUid} to match the image.`,
    );
  }
}
