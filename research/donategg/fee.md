> ## Documentation Index
> Fetch the complete documentation index at: https://docs.donate.gg/llms.txt
> Use this file to discover all available pages before exploring further.

# Get the current donation fee

> Resolve the current fee for a config and original on-chain attribution address. Supports native Solana and EVM sources activated for Solana settlement. The observed tip is preserved and the fee amount is capped at gross minus tip. This estimate is not a rate lock. Native Solana donations use their donation event slot; bridged EVM donations use the finalized Solana USDC delivery slot, not the source block or later admission slot. Public: no API key is needed. Send one to use your organization's rate limit. New integrations use `GET /v2/configs/{configId}/fee`.



## OpenAPI

````yaml /openapi.json get /v1/configs/{configId}/fee
openapi: 3.1.1
info:
  title: Donate API
  version: 2.0.0
  description: >-
    Find charities and campaigns, create donation configs, and read what coins
    and donors have given. Every path starts with its version. Build on `/v2`.
    Its responses hold their own resource and references `{ type, id }` to
    others; every list is `{ items, nextCursor }`; amounts are integer strings
    whose name carries the unit (`UsdE6`, `Atomic`); and every error is `{
    "code": string, "message": string }`. `/v1` is the earlier surface: it keeps
    working, knows only charities, and has its own shapes and error body (`{
    "error": string, "code": string }`). Public reads work without a key and are
    rate limited per IP address; send `donate-api-key` to use the rate limit of
    your organization, which all its keys share. Creating and listing configs,
    reading project analytics and requesting a charity require the key.
servers:
  - url: https://api.donate.gg/api
    description: Every operation path starts with its version.
security: []
tags:
  - name: Beneficiaries
    description: >-
      A beneficiary is something a donation can pay: a charity or a campaign.
      Search for one to name in a config, or resolve the references a config or
      a coin holds into what to show.
  - name: Charities
    description: Registered non-profits listed on Donate.
  - name: Campaigns
    description: >-
      Fundraisers created on Donate or imported from a provider, their donation
      messages and their deposit addresses.
  - name: Configs
    description: >-
      A config is a permanent split: the beneficiaries a donation pays and the
      weight each receives. A donation is made against a config id.
  - name: Coins
    description: >-
      A coin is a token whose fees donate through a config: who it pays, what it
      has given, and how it ranks.
  - name: Donations
    description: >-
      The state of a donation that crosses chains. The donations a charity or a
      campaign has received are listed under Charities and Campaigns.
  - name: Charity requests
    description: >-
      Find a charity in an official register and ask Donate to list it when it
      is not listed yet.
  - name: Reference data
    description: Supported chains and campaign categories.
  - name: Users
    description: People with a Donate profile.
paths:
  /v1/configs/{configId}/fee:
    get:
      tags:
        - Configs
      summary: Get the current donation fee
      description: >-
        Resolve the current fee for a config and original on-chain attribution
        address. Supports native Solana and EVM sources activated for Solana
        settlement. The observed tip is preserved and the fee amount is capped
        at gross minus tip. This estimate is not a rate lock. Native Solana
        donations use their donation event slot; bridged EVM donations use the
        finalized Solana USDC delivery slot, not the source block or later
        admission slot. Public: no API key is needed. Send one to use your
        organization's rate limit. New integrations use `GET
        /v2/configs/{configId}/fee`.
      operationId: v1.configs.fee
      parameters:
        - name: configId
          in: path
          required: true
          schema:
            type: string
            description: Config ID (base58 or hex)
        - name: chainId
          in: query
          required: true
          schema:
            type: number
            description: Chain ID
          allowEmptyValue: true
          allowReserved: true
        - name: sourceAddress
          in: query
          required: true
          schema:
            type: string
          allowEmptyValue: true
          allowReserved: true
        - name: donate-api-key
          in: header
          required: false
          schema:
            type: string
          description: >-
            Optional. Your API key. With it the request counts against your
            organization's rate limit; without it, against the limit of your IP
            address.
      responses:
        '200':
          description: OK
          content:
            application/json:
              schema:
                type: object
                properties:
                  feeBps:
                    type: string
                  basis:
                    enum:
                      - legacy_config
                      - developer_config
                      - partner_address
                      - donate
                    type: string
                  policyVersion:
                    type: string
                  evaluatedSlot:
                    type: string
                  activationSlot:
                    anyOf:
                      - type: string
                      - type: 'null'
                required:
                  - feeBps
                  - basis
                  - policyVersion
                  - evaluatedSlot
                  - activationSlot
        '400':
          description: '400'
          content:
            application/json:
              schema:
                type: object
                properties:
                  error:
                    type: string
                  code:
                    enum:
                      - VALIDATION_ERROR
                    type: string
                  issues:
                    type: array
                    items:
                      anyOf:
                        - {}
                        - type: 'null'
                required:
                  - error
                  - code
        '404':
          description: '404'
          content:
            application/json:
              schema:
                type: object
                properties:
                  error:
                    type: string
                  code:
                    enum:
                      - NOT_FOUND
                    type: string
                required:
                  - error
                  - code
        '503':
          description: '503'
          content:
            application/json:
              schema:
                type: object
                properties:
                  error:
                    type: string
                  code:
                    enum:
                      - PROVIDER_UNAVAILABLE
                    type: string
                required:
                  - error
                  - code
      security: []

````

This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.