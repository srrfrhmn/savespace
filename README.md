# savespace

An anxiety-conscious personal finance app. SaveSpace converts raw numbers into calm, true, contextual insights.

## Layout

```
crates/     Rust: shared core, API, worker, domains, platform
bindings/   savespace-core for web (WASM) and mobile (UniFFI)
apps/       Web, iOS, and Android apps
clients/    OpenAPI spec and generated clients
e2e/        End-to-end tests
infra/      Terraform and operations
evals/      Insight evaluation sets
docs/       Design doc, threat model, RFCs
```

## Documentation

- [Design document](docs/design-doc.md)
- [Contributing](CONTRIBUTING.md)
- [Infrastructure](infra/README.md)
