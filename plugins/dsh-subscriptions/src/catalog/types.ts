/** models.dev 的推理选项：effort 带可选档位；toggle / budget_tokens 等只表明形态，没有档位。 */
export interface ModelsDevReasoningOption {
  type: string
  values: readonly string[]
}

export interface ModelsDevModel {
  id: string
  name: string
  /** 缺省即对话模型；embedding / image / video 等类型显式标出。 */
  type: string | undefined
  /** deprecated 的条目不进账号清单。 */
  status: string | undefined
  reasoning: boolean
  reasoningOptions: readonly ModelsDevReasoningOption[]
  modalities: {
    input: readonly string[]
    output: readonly string[]
  }
  limit: {
    context: number | undefined
    output: number | undefined
  }
  /** 模型级 provider 覆写（npm 协议包与 API 地址）；经 `modelsDevModels` 合并 Provider 级默认值。 */
  protocol?: {
    npm?: string
    api?: string
  }
}

export interface ModelsDevProvider {
  id: string
  name: string
  npm?: string
  api?: string
  models: readonly ModelsDevModel[]
}

export interface ModelsDevCatalog {
  providers: readonly ModelsDevProvider[]
  providerById: ReadonlyMap<string, ModelsDevProvider>
}
