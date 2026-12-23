FROM node:24-alpine

WORKDIR /app

RUN corepack enable

COPY package.json yarn.lock .yarnrc.yml ./
COPY .yarn/releases ./.yarn/releases
# Instala dependencies + devDependencies de propósito. Os scripts start:rest:*
# rodam o TypeScript direto, sem build: `@swc/core` (via tools/swc-register.cjs)
# e `tsconfig-paths` são carregados no boot, então estão declarados em
# `dependencies` — um `--production` aqui não pode derrubar o container com
# "Cannot find module '@swc/core'".
RUN yarn install --immutable

COPY tsconfig.json ./
COPY shared ./shared
COPY 01-rest ./01-rest
# 02-grpc/exams.proto é lido em runtime por `loadSync` (ver grpc-client.ts
# e main.ts) — não é compilado para dentro de nenhum bundle. Sem copiar a
# pasta inteira, o serviço gRPC morre no boot com
# "ENOENT: no such file or directory, open '.../exams.proto'".
COPY 02-grpc ./02-grpc
# benchmark/ não roda em nenhum serviço do compose, mas yarn benchmark:payload
# precisa existir dentro da imagem para ser reproduzível a partir dela —
# mesma lógica do .proto: o script lê shared/ e 02-grpc/ em runtime.
COPY benchmark ./benchmark
# tools/ carrega o require hook do swc (tools/swc-register.cjs e
# tools/swc-options.cjs) usado pelos scripts start:rest:* e start:grpc —
# sem esta camada o container morre no boot com "Cannot find module".
COPY tools ./tools

CMD ["yarn", "start:rest:2"]
