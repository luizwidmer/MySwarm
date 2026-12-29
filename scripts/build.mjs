import { build } from 'esbuild';
import { tsImport } from 'tsx/esm/api';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { logo } from './mark.mjs';
const dest = 'plugins/myswarm/server';
const assets = 'plugins/myswarm/assets';
await mkdir(assets, { recursive: true });
for (const dark of [false, true]) {
  const suffix = dark ? '-dark.svg' : '.svg';
  await writeFile(assets + '/mark' + suffix, logo({ dark }));
  await writeFile(assets + '/bee' + suffix, logo({ compact: true, dark }));
}
await mkdir(dest, { recursive: true });
const config = {
  bundle: true,
  target: 'node24',
  format: 'esm',
  platform: 'node',
  minify: true,
  legalComments: 'eof',
};
for (const file of ['server', 'supervisor', 'dashboard']) {
  await build({
    ...config,
    entryPoints: ['src/' + file + '.ts'],
    outfile: dest + '/' + file + '.mjs',
    banner: {
      js: 'import {createRequire as __req} from "node:module";const require=__req(import.meta.url);',
    },
  });
}
const js = await build({
  bundle: true,
  entryPoints: ['src/view.ts'],
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  minify: true,
  write: false,
});
const css = await readFile('src/view.css', 'utf8');
const body = await readFile('src/view.html', 'utf8');
const html = body
  .replace('<!--LOGO-->', () => logo({ inline: true }))
  .replace('<!--CSS-->', () => '<style>' + css + '</style>')
  .replace(
    '<!--JS-->',
    () => '<script>' + js.outputFiles[0].text.replaceAll('</script', '<\\/script') + '</script>',
  );
await writeFile(dest + '/dashboard.html', html);
const { outputSchemas } = await tsImport('../src/prompts.ts', import.meta.url);
for (const [name, data] of Object.entries(outputSchemas()))
  await writeFile(dest + '/' + name + '.json', JSON.stringify(data, null, 2) + '\n');
const manifest = JSON.parse(await readFile('plugins/myswarm/plugin.json', 'utf8'));
const { name, version, author, description, extensions } = manifest;
await writeFile(
  'plugins/myswarm/.codex-plugin/plugin.json',
  JSON.stringify(
    {
      name,
      version,
      author,
      description,
      skills: './skills/',
      mcpServers: './mcp.json',
      interface: extensions['com.openai'].interface,
    },
    null,
    2,
  ) + '\n',
);
