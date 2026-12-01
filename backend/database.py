"""Compatibility schema for migration from the existing Prisma/PostgreSQL tables.

The schema snapshot is owned by the backend. No Node/Prisma process is used at runtime.
"""
import json
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import Boolean, Column, DateTime, Float, ForeignKeyConstraint, Integer, JSON, MetaData, String, Table, Text, UniqueConstraint, create_engine
from sqlalchemy.orm import sessionmaker


def now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


metadata = MetaData()
tables = {}
source = Path(__file__).with_name("schema.prisma").read_text(encoding="utf-8")
models = re.findall(r"model\s+(\w+)\s*\{(.*?)^\}", source, re.S | re.M)
names = {name: (re.search(r'@@map\("([^\"]+)"\)', body).group(1) if '@@map(' in body else name) for name, body in models}
types = {"String": Text, "Int": Integer, "Float": Float, "Boolean": Boolean, "DateTime": DateTime, "Json": JSON, 'Unsupported("jsonb")': JSON}
relationships = []
for name, body in models:
    columns = []
    for line in body.splitlines():
        match = re.match(r'\s*(\w+)\s+(Unsupported\("jsonb"\)|\w+)(\??)(\[\])?\s*(.*)', line)
        if not match:
            continue
        field, kind, optional, array, attrs = match.groups()
        if kind not in types or array:
            relation = re.search(r"@relation\(fields:\s*\[([^\]]+)\],\s*references:\s*\[([^\]]+)\](?:,\s*onDelete:\s*(\w+))?", attrs)
            if relation and kind in names:
                relationships.append((name, relation.group(1).strip(), kind, relation.group(2).strip(), relation.group(3)))
            continue
        kwargs = {"primary_key": "@id" in attrs, "nullable": bool(optional), "unique": "@unique" in attrs}
        default = re.search(r'@default\(("(?:[^"\\]|\\.)*"|true|false|-?[\d.]+)\)', attrs)
        if "@default(cuid())" in attrs:
            kwargs["default"] = lambda: uuid.uuid4().hex
        elif "@default(now())" in attrs or "@updatedAt" in attrs:
            kwargs["default"] = now
        elif default:
            kwargs["default"] = json.loads(default.group(1))
        if field == "userId":
            kwargs["index"] = True
        columns.append(Column(field, types[kind], **kwargs))
    table = Table(names[name], metadata, *columns)
    for group in re.findall(r"@@unique\(\[([^\]]+)\]\)", body):
        table.append_constraint(UniqueConstraint(*[x.strip() for x in group.split(",")]))
    tables[name] = table
for model, field, parent, reference, deletion in relationships:
    if field in tables[model].c and reference in tables[parent].c:
        tables[model].append_constraint(ForeignKeyConstraint([field], [f"{names[parent]}.{reference}"], ondelete={"Cascade": "CASCADE", "SetNull": "SET NULL"}.get(deletion)))

url = os.getenv("DATABASE_URL", "sqlite:///./split-development.db")
if url.startswith("postgresql://"):
    url = url.replace("postgresql://", "postgresql+psycopg://", 1)
kwargs = {"pool_pre_ping": True}
if url.startswith("sqlite"):
    kwargs["connect_args"] = {"check_same_thread": False, "timeout": 15}
else:
    kwargs.update(pool_size=10, max_overflow=20, pool_timeout=10)
engine = create_engine(url, **kwargs)
metadata.create_all(engine)
Session = sessionmaker(engine)


def db():
    with Session() as session:
        yield session


def wire(value):
    if isinstance(value, datetime):
        return value.isoformat(timespec="milliseconds") + ("Z" if value.tzinfo is None else "")
    if isinstance(value, dict):
        return {k: wire(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [wire(v) for v in value]
    return value
