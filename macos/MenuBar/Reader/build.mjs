import {build} from 'esbuild'
import {readFileSync,writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
const read=name=>readFileSync(new URL(name,import.meta.url),'utf8')
const js=(await build({entryPoints:[fileURLToPath(new URL('main.tsx',import.meta.url))],bundle:true,write:false,jsx:'automatic',target:'safari18',minify:true,legalComments:'none'})).outputFiles[0].text
const body=(js+';\n'+read('sage.js')).replaceAll(/<\/script/gi,'<\\/script')
writeFileSync(process.argv[2],`<!DOCTYPE html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src data:; connect-src http://127.0.0.1:4319; media-src blob: data:; img-src data: blob:; base-uri 'none'; form-action 'none'"><title>Still Reader</title><style>${read('reader.css')}</style><body><div id="root"></div><script>${body}</script></body></html>`)
