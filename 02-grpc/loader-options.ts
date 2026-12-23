/** Fonte única das opções de carregamento do `.proto`.
 *
 *  Mora num módulo próprio porque TODO mundo que abre `exams.proto` precisa
 *  delas: o servidor (`main.ts`), o cliente (`grpc-client.ts`), os testes e o
 *  benchmark. Divergir em qualquer um desses pontos faria cliente e servidor
 *  interpretarem o mesmo contrato de formas diferentes — `enums: String` num
 *  lado e o default numérico no outro já custou um `unknown protobuf status: 1`
 *  durante a implementação. Mantendo a constante num lugar só, a divergência
 *  deixa de ser possível em vez de ser testada.
 */
export const LOADER_OPTIONS = {
  keepCase: false,
  enums: String,
  defaults: true,
  oneofs: true,
} as const
