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
# Mesma natureza do .proto, e não é analogia: `03-graphql/schema.graphql` é
# lido do disco quando o servidor SOBE, por `typePaths` em app.module.ts.
# Omitir esta linha não quebra o build — ele passa inteiro, verde — e quebra o
# `listen` com "ENOENT: no such file or directory, open '.../schema.graphql'".
# Um build verde aqui não é prova de que o serviço responde; a prova é uma
# query contra a 3020.
COPY 03-graphql ./03-graphql
# Este não lê arquivo nenhum do disco em runtime — não há `.proto` nem SDL
# aqui, o protocolo inteiro é TypeScript. A linha existe pelo motivo mais
# simples: sem ela `yarn start:websocket` não acha `04-websocket/main.ts`.
#
# A dependência de runtime dele é outra e já está resolvida acima: o módulo da
# 3030 registra os controllers do NÍVEL 3 (`01-rest/nivel-3/`) no mesmo
# container, porque publicador e assinante precisam do mesmo
# `ExamEventEmitter`. Remover a linha `COPY 01-rest` quebraria esta porta
# junto com as quatro REST.
COPY 04-websocket ./04-websocket
# benchmark/ não roda em nenhum serviço do compose, mas yarn benchmark:payload,
# yarn benchmark:roundtrips e yarn benchmark:notification precisam existir
# dentro da imagem para serem reproduzíveis a partir dela — mesma lógica do
# .proto: os scripts leem shared/, 01-rest/, 02-grpc/, 03-graphql/ e
# 04-websocket/ em runtime.
COPY benchmark ./benchmark
# tools/ carrega o require hook do swc (tools/swc-register.cjs e
# tools/swc-options.cjs) usado pelos scripts start:rest:*, start:grpc,
# start:graphql e start:websocket — sem esta camada o container morre no boot
# com "Cannot find module".
COPY tools ./tools

CMD ["yarn", "start:rest:2"]
