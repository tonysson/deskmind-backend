# 8.1a : l'image de DeskMind (backend). UNE image, trois rôles : API, worker et migrations.
# Construire : docker build -t deskmind-backend .

# --- Étape 1 : compiler. Elle a tous les outils, et elle sera jetée. ---
FROM node:22-slim AS build
WORKDIR /app
# Les dépendances d'abord, le code ensuite : si seul le code change, Docker réutilise cette couche au lieu de tout réinstaller.
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# --- Étape 2 : les dépendances de production seulement (ni TypeScript, ni Vitest, ni ESLint). ---
FROM node:22-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# --- Étape 3 : l'image finale. On n'y copie QUE ce qui sert à tourner. ---
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY migrations ./migrations
# Le CRM et la facturation de démonstration : l'API les lit au démarrage.
COPY data/crm ./data/crm
COPY data/billing ./data/billing
# 8.5c : les certificats PUBLICS d'Amazon RDS. Ils servent à vérifier que la base est bien la nôtre. Ce n'est pas un secret.
COPY certs ./certs

# « node » est un utilisateur sans privilège, déjà présent dans l'image. Sans cette ligne, tout tournerait en root.
USER node
EXPOSE 3000
# Le rôle par défaut : l'API. Le worker et la migration utilisent la même image, avec une autre commande.
# « node » directement, pas « npm start » : le signal d'arrêt doit arriver à NOTRE code, pas à npm.
CMD ["node", "--enable-source-maps", "dist/server.js"]