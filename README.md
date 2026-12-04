# Just Monika — AI Chat (Nemotron + Continuous Memory)

Um chatbot interativo da **Monika** (*Doki Doki Literature Club!*) na sala espacial (*Just Monika*), construído com **Next.js**, **NVIDIA Nemotron** e **Neon Postgres (`pgvector`)** para memória contínua de longo prazo entre sessões.

## Recursos

- **Cena Just Monika em camadas:** Sprites do *Monika After Story* (`1280×850`) com troca de expressões, poses, modo Dia/Noite e piscada automática.
- **Memória Contínua com Duas IAs:**
  - **IA Consolidadora (`nvidia/nemotron-3.5-bolt-e4b` + `nvidia/nemotron-3.5-embed-1b`):** Roda em segundo plano (`after()`) extraindo fatos fixos (*Core Memory*), atualizando fatos alterados, resumindo sessões e indexando lembranças episódicas em vetores de 2048 dimensões.
  - **IA da Monika (`nvidia/nemotron-3.5-lightning-30b-a3b`):** Recupera os fatos fixos, as lembranças relevantes por similaridade vetorial (`pgvector`) e o resumo das conversas anteriores antes de responder.
- **Painel de Memórias e Histórico:** Visualize e gerencie o que a Monika lembra sobre você e alterne entre conversas salvas no banco.

## Configuração Local

1. Instale as dependências:
   ```bash
   npm install
   ```
2. Copie `.env.example` para `.env.local` e preencha suas chaves:
   ```bash
   cp .env.example .env.local
   ```
   - `NVIDIA_API_KEY`: sua chave da [NVIDIA NIM](https://build.nvidia.com/)
   - `NVIDIA_MODEL`: `nvidia/nemotron-3.5-lightning-30b-a3b`
   - `DATABASE_URL`: string de conexão Postgres (Neon / Supabase) com extensão `pgvector`
3. Rode em desenvolvimento:
   ```bash
   npm run dev
   ```

## Deploy na Vercel

Configure `NVIDIA_API_KEY`, `NVIDIA_MODEL` e `DATABASE_URL` nas **Environment Variables** do projeto na Vercel e faça o deploy.
