import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const capacitorWebDirectory = resolve("dist/capacitor");

await mkdir(capacitorWebDirectory, { recursive: true });
await writeFile(
  resolve(capacitorWebDirectory, "index.html"),
  `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="theme-color" content="#2563eb">
    <title>Tejoc</title>
  </head>
  <body>
    <main>
      <h1>Tejoc</h1>
      <p>Connect to the internet to use Tejoc.</p>
      <a href="https://tejoc.com">Open Tejoc</a>
    </main>
  </body>
</html>
`,
  "utf8",
);
