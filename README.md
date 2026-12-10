# Rizzo — editor de fotos local, sem IA

Editor de fotos que roda no seu computador, direto no navegador. Nada é enviado para a internet
e nenhuma edição usa IA: tudo é matemática de cor (LUTs 3D, curvas, níveis) e ótica (desfoque gaussiano com máscara), processado na placa de vídeo via WebGL2.

## Como rodar

Precisa do [Node.js](https://nodejs.org) 20 ou mais novo (baixe a versão LTS).

```bash
cd rizzo-editor
npm install      # só na primeira vez
npm run dev      # abre o app no navegador (http://localhost:5173)
```

Para gerar uma versão final e abrir sem o modo de desenvolvimento:

```bash
npm run build
npm run preview
```

## O que tem

**Filtros (24 looks + os seus)**: Natural, Filme, Moody, Cinema, Vintage e P&B. Cada filtro é uma receita de cor
(curvas por canal, matiz por faixa, tonalização de sombras/altas-luzes, esmaecido) transformada numa LUT 3D.
Intensidade ajustável, miniaturas com a sua própria foto.
- **Salvar meu filtro**: guarda seus ajustes atuais como um filtro de um clique (aba "Meus").
- **Importar LUT .cube**: use LUTs do Lightroom/Premiere/DaVinci (ou arraste o arquivo .cube para a janela).

**Automático (sem IA)**: botão *Auto* (ou tecla A) lê o histograma da foto e acerta pontos de preto/branco e
dominante de cor por canal. Força ajustável.

**Ajustes**: exposição, contraste, altas-luzes, sombras, brancos, pretos, temperatura, tonalidade, vibração,
saturação, curvas (RGB e por canal), nitidez, esmaecer, vinheta e granulação de filme.

**Sol (botão ☀ ou tecla S)**: 24 luzes de sol naturais (hora dourada, fim de tarde, contraluz, raio de janela,
pôr do sol, sol no cabelo, cinema dourado…). Sem IA: a luz pousa nas áreas claras da foto (luminância), os contornos
virados para o sol ganham brilho e o lado oposto recebe sombras quentes. Toque/arraste na foto para mudar de onde vem o sol;
ajuste intensidade, calor, rosado, tamanho, raios, névoa, reflexo de lente e mais.

**Luz atrás das pessoas** (aba Sol): "Detectar automático" acha as pessoas (ou use "Selecionar com retângulo",
que separa as pessoas do fundo pela cor e pelo contorno, sem IA) e a luz passa
por trás delas, contornando cabelo e ombros do lado do sol. Ajuste com o pincel (Pintar pessoas / Apagar).
O mesmo botão existe no Desfoque, para desfocar só o fundo.
*Esta é a única parte com IA*: um detector de pessoas (MediaPipe, licença Apache 2.0) que roda no próprio aparelho,
baixado uma vez (~16 MB) e guardado para funcionar offline. Ele só gera a máscara; a edição continua sem IA.

**Desfoque de fundo** (aba Desfoque), com intensidade ajustável:
- *Círculo*: foco circular, arraste para posicionar; ajuste tamanho e suavidade da transição.
- *Faixa*: efeito miniatura (tilt-shift), com ângulo.
- *Pincel*: desfoca tudo e você pinta com "Manter nítido" a pessoa/objeto (ou "Desfocar" para o contrário).
  O pincel também refina o Círculo e a Faixa. "Mostrar máscara" exibe em vermelho onde está desfocando.

**Exportar**: escolha Pequena (2048 px, arquivo leve para redes) ou Grande (resolução original, qualidade máxima).
A foto exportada sai sem metadados: nada de EXIF, XMP ou C2PA, então nenhuma rede social marca a foto como "feita com IA".

**Outros**: segurar *Antes* (ou a tecla `\`) mostra o original; desfazer/refazer ilimitado; exportar em JPG, PNG ou WebP; histograma ao vivo.

## Atalhos

| Tecla | Ação |
|---|---|
| Ctrl/⌘ + Z / Ctrl/⌘ + Shift + Z | Desfazer / refazer |
| Ctrl/⌘ + O | Abrir foto |
| Ctrl/⌘ + S | Exportar |
| `\` (segurar) | Ver original |
| A | Auto-ajuste |
| 1 / 2 / 3 / 4 | Abas Filtros / Ajustes / Sol / Desfoque |
| S | Luz do sol |
| [ e ] | Tamanho do pincel |
| Duplo clique num controle | Volta ao zero |
| Setas (com Shift = passo maior) | Ajuste fino no controle selecionado |

Clique com o botão direito num filtro salvo para apagá-lo.

## Estrutura

- `src/gl/` — pipeline WebGL2 (cor → desfoque em 2 níveis → composição com máscara, vinheta e grão)
- `src/color/` — receitas dos filtros, geração e leitura de LUTs, auto-ajuste por histograma
- `src/ui/` — slider e editor de curvas
- `src/main.ts` — interface
