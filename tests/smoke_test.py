#!/usr/bin/env python3
"""Smoke tests for conversation-to-product pipeline."""
import json
import os

def test_mcp_tools_exist():
    assert os.path.exists("mcp/tools.json")
    with open("mcp/tools.json") as f:
        data = json.load(f)
    assert "tools" in data
    assert len(data["tools"]) >= 3

def test_hermes_soul_exists():
    assert os.path.exists("hermes/soul.md")

def test_docs_exist():
    assert os.path.exists("docs/pair.html")
    assert os.path.exists("docs/history.html")

if __name__ == "__main__":
    test_mcp_tools_exist()
    test_hermes_soul_exists()
    test_docs_exist()
    print("Smoke tests passed")
