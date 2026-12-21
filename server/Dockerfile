FROM python:3.13-slim
WORKDIR /app
RUN pip install --no-cache-dir aiohttp==3.13.3 && useradd --uid 10002 --create-home gate && mkdir /state && chown gate /state
COPY gateway.py branches.py ./
USER gate
CMD ["python","-u","gateway.py"]

