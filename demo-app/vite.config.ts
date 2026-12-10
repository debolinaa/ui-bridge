import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react({
      babel: {
        plugins: [
          function uiBridgeBabelPlugin({ types: t }: any) {
            return {
              name: 'ui-bridge-source-attribute',
              visitor: {
                JSXOpeningElement(jsxPath: any, state: any) {
                  const filename = state.filename || state.file?.opts?.filename;
                  if (!filename || !filename.includes('src') || filename.includes('node_modules')) return;

                  const nameNode = jsxPath.node.name;
                  if (t.isJSXIdentifier(nameNode) && (nameNode.name === 'Fragment' || nameNode.name === 'React.Fragment')) {
                    return;
                  }

                  const hasSource = jsxPath.node.attributes.some(
                    (attr: any) => t.isJSXAttribute(attr) && attr.name && attr.name.name === 'data-ui-source'
                  );
                  if (hasSource) return;

                  const loc = jsxPath.node.loc;
                  const line = loc ? loc.start.line : 1;

                  let relPath = filename.replace(/\\/g, '/');
                  const srcIndex = relPath.indexOf('src/');
                  if (srcIndex !== -1) {
                    relPath = relPath.slice(srcIndex);
                  }

                  jsxPath.node.attributes.push(
                    t.jsxAttribute(
                      t.jsxIdentifier('data-ui-source'),
                      t.stringLiteral(`${relPath}:${line}`)
                    )
                  );

                  const base = path.basename(filename, path.extname(filename));
                  const compName = base && base[0] === base[0].toUpperCase() ? base : 'Component';

                  const hasComponent = jsxPath.node.attributes.some(
                    (attr: any) => t.isJSXAttribute(attr) && attr.name && attr.name.name === 'data-ui-component'
                  );
                  if (!hasComponent) {
                    jsxPath.node.attributes.push(
                      t.jsxAttribute(
                        t.jsxIdentifier('data-ui-component'),
                        t.stringLiteral(compName)
                      )
                    );
                  }
                },
              },
            };
          },
        ],
      },
    }),
  ],
  server: {
    host: '127.0.0.1',
    port: 5173,
    cors: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 5173,
  },
});
