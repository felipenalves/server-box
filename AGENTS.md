# AGENTS.md — server-box

Estas regras complementam o `AGENTS.md` do repositório pai. O server-box é o
monitor do J5 e o runtime real fica no aparelho, não no Mac.

## Contrato do serviço

- `server.js` serve a página em `:8080`, `/health` e `/api/monitor`.
- O painel é sem PIN por decisão do Felipe: proteção é a rede local/Tailscale;
  confirme firewall/ACL da rede antes de qualquer deploy e mantenha a porta
  fora do roteador.
- `monitor.js` deve degradar com segurança quando o Android não expuser uma
  métrica. Temperatura de CPU nula sem root é comportamento esperado; não
  inventar valor nem transformar limitação do Android em erro falso.
- Preservar headers de segurança, `Cache-Control: no-store` nas APIs e a
  leitura local do host.
- O Mac não deve virar servidor permanente; produção roda no J5.

## Desenvolvimento e verificação

- Rodar `node --test test/*.test.mjs`; este projeto não depende de um script
  `npm test`.
- Depois de mudar a UI, verificar desktop e mobile sem quebrar o design e os
  cards existentes. Teste estático não substitui inspeção visual quando a
  alteração for de layout.
- Depois de mudar o monitor, testar `/health` e `/api/monitor` e cobrir
  fallback/limitação do Termux nos testes.
- A verificação HTTP mínima é `curl -fsS http://127.0.0.1:8080/health` e
  `curl -fsS http://127.0.0.1:8080/api/monitor`; quando o teste for remoto,
  use o IP do J5 dentro da LAN/Tailscale.
- Não interromper o server-box ou o cron ativo só para diagnosticar. Preferir
  endpoint HTTP e observação não destrutiva.

## Deploy e segurança

- O J5 usa watchdog/cron para manter o serviço; não criar outro supervisor
  paralelo nem matar o processo ativo sem motivo comprovado.
- Não commitar `.env`, tokens, senhas ou dados vivos do J5. O dashboard não
  deve expor comandos completos do cron, credenciais ou caminhos sensíveis.
- Não fazer commit, push, deploy ou reinício remoto sem pedido explícito do
  Felipe. Antes de qualquer mudança, conferir `git status` e preservar trabalho
  de outros agentes.
- Uma mudança só está pronta quando os endpoints respondem, a suíte passa e
  `git diff --check` não aponta erro.
