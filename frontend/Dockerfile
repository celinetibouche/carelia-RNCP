FROM node:24-alpine AS development

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

EXPOSE 5173

CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0", "--port", "5173"]

FROM development AS build

RUN npm run build

# Production : un serveur nginx sert les fichiers compilés et relaie /api vers les services
# (configuration dans nginx.conf). Node n'est plus nécessaire à l'exécution : image plus légère
# et moins de logiciels exposés.
FROM nginx:1.27-alpine AS production

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80
