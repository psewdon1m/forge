FROM python:3.12-slim
RUN pip install --no-cache-dir 'omni-agent-harness[mcp]==0.3.0'
ENV HOME=/tmp PYTHONDONTWRITEBYTECODE=1
USER 65534:65534
WORKDIR /tmp
ENTRYPOINT ["python","-I","-u","/opt/mind.py"]
COPY mind.py /opt/mind.py
