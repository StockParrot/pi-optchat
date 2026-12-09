# Pi + OptChat local e portátil

## Uso (Bash)

```bash
cd /caminho/para/optchatpi
source ./pi_on_path.sh
cd /caminho/para/seu/projeto
pi
```

`pi_off_path` restaura o PATH anterior. Nada é escrito no `.bashrc` nem instalado
globalmente. O diretório atual é mantido: Pi trabalha onde você o chamou.
Na primeira abertura, faça `/login`, crie um perfil OptChat e configure seus modelos.
**Antes de conversar**, confira `/optchat model` e `/optchat agents model`: os padrões
upstream são modelos Anthropic e compressão/subagentes fazem chamadas adicionais pagas.

## Atualizar código → build → usar

```bash
cd /caminho/para/optchatpi
# Edite source/pi e/ou source/pi-optchat; gerencie seus commits e merges normalmente.
# Para buscar upstream, você mesmo escolhe quando executar git pull em cada repositório.
./build_pi.sh
# Feche/reabra Pi para usar a nova build.
```

Na primeira instalação, sem o lançador da raiz ainda:
`bash source/local-install/build.sh`.

O script nunca clona nem dá pull. Usa estes dois checkouts, incluindo alterações ainda
não commitadas. Somente dependências de terceiros vêm do npm; **todos os pacotes Pi e
OptChat vêm dos fontes locais**. Nenhuma identidade Git global é alterada.

O build instala dependências com `--ignore-scripts`, hidrata o catálogo de modelos em
arquivos ignorados pelo Git, compila/empacota Pi com seu mecanismo oficial de artefatos,
compila e verifica OptChat numa cópia, instala os tarballs locais e testa o carregamento
real da extensão via RPC sem chamar modelos. Só depois troca `build/current` atomicamente.
Falhas preservam a versão ativa. Builds anteriores são mantidas para processos abertos;
apague releases antigas manualmente **com todos os Pi fechados**.

`./build_pi.sh --offline-model-data` reutiliza dados de modelos já hidratados. Isso não
significa build totalmente offline: npm ainda pode precisar buscar dependências.
O cache npm fica em `.cache/npm`; pode ser apagado com todos os builds encerrados.
Não altere manifests/lockfiles upstream para instalar: as adaptações são feitas na cópia.
Os consumidores gerados usam a versão de `@aws-sdk/middleware-websocket` travada
no lockfile do Pi: o registry já anunciou um tarball mais novo que retornava 404.

Para repetir os testes da instalação (ativação, relocação, RPC sem modelos e sem
Node/npm no PATH do sistema): `bash source/local-install/verify-install.sh`.
O lançador também encaminha `pi mcp ...` como comando administrativo, sem carregar
OptChat nem exigir modelo. Os MCPs gerais desta instalação ficam em
`data/pi/agent/mcp.json` (ou no `PI_CODING_AGENT_DIR` escolhido); ficam disponíveis
aos perfis OptChat, inclusive Ranger. Configuração por projeto fica em `.pi/mcp.json`.
Nesta montagem, três auxiliares de testes do OptChat precisaram aceitar `readonly
string[]`, conforme a API do Pi local; são alterações pequenas no checkout OptChat,
sem commits automáticos. Os 62 testes afetados passaram offline.

## Portabilidade e conteúdo

- `runtime/linux-x64/`, `runtime/linux-arm64/`: Node **22.23.5 e npm**, distribuições
  oficiais completas, com licenças. Bootstrap via HTTPS e SHA-256 fixado no script.
- `bin/pi`: lançador que escolhe o runtime pela arquitetura. Nem Node nem npm do
  sistema são necessários para **rodar ou reconstruir** depois do bootstrap.
- `build/releases/<id>/app/`: instalação independente dos fontes, JavaScript/Wasm.
- `build/releases/<id>/artifacts/`: tarballs locais e manifesto de integridade.
- `build/releases/<id>/build-info.json`: commits, estado dos fontes, versões e builder.
- `build/current`: link **relativo**, para sobreviver à mudança de caminho no Dropbox.
- `data/pi/agent/`: login, configurações e sessões desta instalação.
- `data/optchat/`: perfis e memórias persistentes; rebuild não os apaga.
- `source/local-install/`: scripts mantidos fora dos repositórios upstream.
- `source/tickets/` e `source/memo/`: acompanhamento e memória do trabalho.

A instalação funciona em Linux glibc x86-64 e ARM64 compatíveis com Node 22
(glibc >= 2.28). ARM64 tem runtime embarcado, mas precisa ser validado no aparelho:
não há hardware ARM neste computador. A árvore de runtime é checada no build para
recusar futuras dependências obrigatórias específicas de plataforma. Aceleradores
nativos opcionais podem usar fallback. Alpine/musl e Windows não são suportados por
estes lançadores; Windows precisa de runtime e scripts próprios, não WSL disfarçado.

Requisitos do sistema: Bash, Git e utilitários Linux usuais. Para o bootstrap: curl,
tar/xz e sha256sum. Git continua necessário ao OptChat para checkpoints da memória.
A pasta já montada dispensa npm/Node instalados e não baixa pacotes para iniciar Pi.
Acesso aos provedores e catálogo de modelos em execução pode exigir internet.

**Dropbox:** espere sincronizar tudo e preserve links simbólicos/permissões de execução.
Não rode builds simultâneos em dois computadores. `build/.build-lock` bloqueia outro
builder, mas Dropbox não é um sistema de locks distribuídos: evite concorrência também
manualmente. Não abra o mesmo perfil OptChat em computadores diferentes ao mesmo tempo;
o socket de coordenação upstream é local e não protege contra isso.

**Credenciais:** `data/pi/agent/auth.json` pode conter tokens e vai junto no Dropbox.
Para deixar credenciais/sessões fora dele, defina `PI_CODING_AGENT_DIR` antes de rodar Pi.
`OPTCHAT_HOME` também pode apontar para outra pasta. Variáveis são respeitadas pelo
lançador. Não compartilhe a pasta contendo credenciais ou memórias privadas.

Para voltar a uma release anterior, feche Pi e substitua `build/current` por um link
relativo para `releases/<id>`. Use este script de build para atualizar; não use
`pi update --self`, que segue o fluxo upstream de instalação npm.

## Distribuição GitHub (StockParrot)

Os forks públicos são `StockParrot/pi` e `StockParrot/pi-optchat`. O segundo também
versiona esta receita em `local-install/`; não precisamos de um terceiro repositório.
`local-install/pi.commit` fixa o commit Pi compatível com aquele commit OptChat.
Os clientes acompanham **somente os forks**, nunca os upstreams automaticamente.

### Primeira instalação em outra máquina

Em Bash, dentro da pasta que deve conter a instalação (pode ter espaços):

```bash
curl -fL https://raw.githubusercontent.com/StockParrot/pi-optchat/main/local-install/install_optchat.sh -o install_optchat.sh
# Inspecione o script baixado antes de executar.
source ./install_optchat.sh
source ./pi_on_path.sh
pi
```

Ou `source ./install_optchat.sh /caminho/da/instalacao`. O script preserva diretório,
PATH e opções do shell chamador. O PATH só muda quando você ativa `pi_on_path.sh`.
Os fontes ficam em `source/pi` e `source/pi-optchat`, runtimes/cache/build/dados dentro
da pasta escolhida. Não exige Node/npm global nem token GitHub para ler os forks.
Os logins, perfis e modelos da máquina nova são configurados no primeiro uso;
nenhuma credencial, sessão ou memória pessoal é distribuída pelo GitHub.

### Atualização nas máquinas consumidoras

```bash
source /caminho/da/instalacao/update_optchat.sh
# Feche/reabra Pi. Para ativar nesta sessão de shell:
source /caminho/da/instalacao/pi_on_path.sh
```

O updater recusa alterações locais e divergência no OptChat, busca o fork, escolhe o
Pi fixado nele e reconstrói com runtime embarcado. Mantém fontes em detached HEAD:
essas máquinas são consumidoras, não fazem merges de upstream. Salva históricos e
commits anteriores em `source/local-install/update-backups/`. Falha de build mantém
release ativa anterior e restaura commits dos fontes; dependências/model-data podem
ter sido atualizados, e o backup permanece para diagnóstico. Dados nunca são apagados.
A troca atômica acontece depois do smoke RPC. Para a verificação de relocação completa,
rode `bash source/local-install/verify-install.sh` (não chama modelos).

### Nesta máquina de desenvolvimento

Os remotes `origin` continuam sendo os upstreams; `fork` aponta para StockParrot.
O diretório `source/local-install/` continua sendo o local de manutenção da receita.
Após implementar, integrar upstream e testar, commite as features nos dois checkouts.
`bash local-install/publish.sh` sincroniza somente os arquivos públicos da receita para
`pi-optchat/local-install/`, fixa o Pi, faz build+verificação e publica **Pi primeiro,
OptChat depois**. Sem force-push: conflitos remotos exigem revisão. Assim clientes
nunca veem um pin para um Pi ainda não publicado. A autenticação usa o Git habitual
ou o `.env` local com `GITHUB_ACTOK`, via askpass temporário; token nunca entra em URL.
A identidade Git é por repositório. O `.env`, dados, exports, logs, backups e memórias
não entram na receita publicada.

O mesmo `source /caminho/da/instalacao/update_optchat.sh` funciona nesta mantenedora:
detecta `origin` upstream + `fork` StockParrot e atualiza **somente pelos forks**,
preservando branches e remotes. Exige fast-forward nos dois projetos, fontes limpos
e receita local idêntica à versão commitada; recusa commits não publicados e edições
na receita. Não integra upstream nem publica automaticamente. Falha de build restaura
os commits mantendo os branches. Logs, backups, dados e releases anteriores ficam.
Um agente pode executar `bash /caminho/da/instalacao/update_optchat.sh` sem encerrar
sua sessão: a release antiga permanece disponível; feche/reabra Pi para usar a nova.

A receita tem testes de integração offline próprios:
`bash source/local-install/test-distribution.sh`. Usam repositórios Git descartáveis,
sem tocar a instalação real: instalação inicial, shell preservado, espaços no caminho,
par fixado, recusa de alterações locais e rollback após erro de build.
