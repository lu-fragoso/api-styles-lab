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
# tools/ carrega o require hook do swc (tools/swc-register.cjs e
# tools/swc-options.cjs) usado pelos scripts start:rest:* — sem esta
# camada o container morre no boot com "Cannot find module".
COPY tools ./tools

CMD ["yarn", "start:rest:2"]
