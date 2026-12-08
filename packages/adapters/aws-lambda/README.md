# @fyrqo/adapter-aws-lambda

```ts
// fyrqo.config.ts
import { awsLambdaAdapter } from '@fyrqo/adapter-aws-lambda'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ adapter: awsLambdaAdapter() })
```

Fyrqo adapter for AWS Lambda (function URLs / API Gateway HTTP API, payload v2).

Run `fyrqo build`; the output location and deploy command are printed at the end.
