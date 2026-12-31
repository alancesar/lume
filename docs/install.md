# Instalação em servidor (systemd)

Para Linux com `systemd`, na mesma rede das lâmpadas. O código fica em `/opt/lume`, os dados em `/var/lib/lume`, e o serviço roda com um usuário próprio, sem privilégios.

> A v1 não tem login: quem alcança a porta controla as lâmpadas. Não exponha a porta à internet.

## Antes de começar

- `git`, Node.js com `npm`, e [`uv`](https://docs.astral.sh/uv/) disponível para o root (confira com `sudo uv --version`).
- Portas liberadas no firewall, só para a rede local: TCP 8000 (interface e API) e UDP 6666, 6667 e 7000 (descoberta das lâmpadas).
- Nenhuma outra instância do Lume rodando na máquina.

## Instalar

```sh
sudo useradd --system --home-dir /var/lib/lume --shell /usr/sbin/nologin lume

sudo git clone https://github.com/alancesar/lume /opt/lume
cd /opt/lume/frontend && sudo npm ci && sudo npm run build
cd /opt/lume/backend && sudo env UV_PYTHON_INSTALL_DIR=/opt/uv-python uv sync --frozen --no-dev

sudo cp /opt/lume/deploy/lume.service /etc/systemd/system/
sudo systemctl daemon-reload
```

O repositório é privado: o `git clone` como root precisa de uma credencial do GitHub. O `UV_PYTHON_INSTALL_DIR` importa: se o `uv` baixar um Python, o padrão é a pasta pessoal do root, que o serviço não consegue ler.

## Levar os dados de uma instalação anterior

Pule esta parte se for começar do zero. Pare a instância antiga e copie os três arquivos juntos, **antes do primeiro início do serviço**. A `master.key` é a única forma de ler as `local_key` do banco.

```sh
# Ajuste a origem: é a pasta que o app mostra ao iniciar, em geral backend/data.
# Versões antigas não a mostram: era o data/ do diretório em que o app rodava.
OLD=/caminho/para/lume/backend/data

sudo install -d -o lume -g lume -m 700 /var/lib/lume
sudo install -o lume -g lume -m 600 \
  "$OLD/lume.db" "$OLD/master.key" "$OLD/config.yaml" /var/lib/lume/
```

## Iniciar

```sh
sudo systemctl enable --now lume
systemctl status lume
curl http://127.0.0.1:8000/api/health    # {"status":"ok"}
```

Abra `http://<ip-do-servidor>:8000`. Uma lâmpada nova começa offline e aparece depois de uma varredura da rede.

## Mudar a configuração

Crie `/etc/lume.env` com as variáveis do [README](../README.md#configuração) e reinicie com `sudo systemctl restart lume`. Exemplo:

```sh
LUME_PORT=8080
```

O serviço só pode gravar em `/var/lib/lume`; não mude o `LUME_DATA_DIR` sem ajustar a unit. Portas abaixo de 1024 também não funcionam com a unit como está.

## Backup

```sh
sudo systemctl stop lume
sudo sh -c 'umask 077; tar -czf /root/lume-backup.tar.gz -C /var/lib lume'
sudo systemctl start lume
```

O arquivo contém o banco e a chave que o decifra: guarde-o como uma senha.

## Atualizar

Faça um backup antes. Uma versão nova pode migrar o banco ao iniciar, e a anterior não abre um banco migrado: para voltar atrás, restaure o backup.

```sh
cd /opt/lume && sudo git pull --ff-only
cd frontend && sudo npm ci && sudo npm run build
cd ../backend && sudo env UV_PYTHON_INSTALL_DIR=/opt/uv-python uv sync --frozen --no-dev
sudo cp /opt/lume/deploy/lume.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl restart lume
```

## Se não funcionar

Veja o log com `journalctl -u lume -n 50`.

| Sintoma | O que fazer |
|---|---|
| `cannot open the device store: ...` | A mensagem diz qual arquivo falhou. Confira se tudo em `/var/lib/lume` é do usuário `lume` e se a `master.key` tem modo 600. Não apague a `master.key`. |
| `start request repeated too quickly` | O serviço desistiu depois de 5 falhas. Corrija a causa e rode `sudo systemctl reset-failed lume && sudo systemctl start lume`. |
| `address already in use` | Outro processo usa a porta. Mude `LUME_PORT`. |
| A API abre, mas a interface dá 404 | Falta o build do front: rode `npm ci` e `npm run build` em `/opt/lume/frontend` e reinicie. |
| Lâmpadas sempre offline | Confira o firewall (UDP 6666, 6667 e 7000) e se o servidor está na mesma rede das lâmpadas. |
